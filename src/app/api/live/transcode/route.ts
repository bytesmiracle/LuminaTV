import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import {
  getFfmpegStatus,
  installFfmpegBinary,
  resolveFfmpegBinary,
  spawnLiveTranscode,
  type LiveTranscodeMode,
} from '@/lib/ffmpeg-live';
import { checkLiveUrlAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 直播实时转封装/轻转码流接口：
 * GET /api/live/transcode?url=<encoded>&mode=audio|full
 * - mode=audio: H.264 视频零拷贝直通，仅将 MP2 / AC-3 音轨转 AAC（CPU 极低）
 * - mode=full : 将 MPEG-2 / AVS+ / H.265 实时零延迟转为 H.264 + AAC
 * 输出标准 HTTP-FLV 实时流（video/x-flv），由前端 mpegts.js 秒开播放。
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  if (sp.get('status') === '1') {
    const status = await getFfmpegStatus();
    return NextResponse.json(status);
  }

  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const targetUrl = (sp.get('url') || '').trim();
  const mode: LiveTranscodeMode = sp.get('mode') === 'audio' ? 'audio' : 'full';

  if (!targetUrl) {
    return jsonError('缺少 url 参数', 400);
  }

  const verdict = await checkLiveUrlAllowed(targetUrl);
  if (!verdict.ok) {
    return jsonError(verdict.reason, 403);
  }

  const ffmpegBin = await resolveFfmpegBinary();
  if (!ffmpegBin) {
    return NextResponse.json(
      { error: '当前环境未检测到 ffmpeg，无法转码广电编码直播流' },
      { status: 503 }
    );
  }

  const proc = spawnLiveTranscode(ffmpegBin, targetUrl, mode);

  const killProc = () => {
    try {
      if (!proc.killed) proc.kill('SIGKILL');
    } catch { /* 忽略 */ }
  };

  if (req.signal.aborted) {
    killProc();
    return new Response(null, { status: 499 });
  }
  req.signal.addEventListener('abort', killProc, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const safeClose = () => {
        if (closed) return;
        closed = true;
        try { controller.close(); } catch { /* 忽略 */ }
      };
      proc.stdout.on('data', (chunk: Buffer) => {
        if (closed) return;
        try {
          controller.enqueue(new Uint8Array(chunk));
        } catch {
          killProc();
          safeClose();
        }
      });
      proc.stdout.on('end', safeClose);
      proc.stdout.on('error', safeClose);
      proc.on('exit', safeClose);
      proc.on('error', safeClose);
    },
    cancel() {
      killProc();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'video/x-flv',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Lumina-Transcode': mode,
    },
  });
}

/**
 * POST /api/live/transcode
 * 仅允许本机或已通过鉴权的请求触发一键自动安装 ffmpeg 静态二进制。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  // 额外校验：仅限本机回环请求（防止局域网其他访客误触发下载）
  const host = (req.headers.get('host') || '').toLowerCase();
  const isLocal = host.startsWith('127.0.0.1:') || host.startsWith('localhost:') || host === '127.0.0.1' || host === 'localhost' || host.startsWith('[::1]');
  if (!isLocal) {
    return jsonError('仅支持在服务端本机安装解码器组件', 403);
  }

  try {
    const status = await installFfmpegBinary();
    return NextResponse.json(status);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '安装 ffmpeg 失败', 502);
  }
}
