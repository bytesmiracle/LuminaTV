import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type LiveTranscodeMode = 'audio' | 'full';

export interface FfmpegStatus {
  installed: boolean;
  binPath: string;
  platform: string;
}

let cachedFfmpeg: { bin: string; checkedAt: number } | null | undefined;
const CACHE_TTL_MS = 10 * 60 * 1000;

/** 限制最大并发实时转码路数，避免多标签页同时开播耗尽 CPU */
const MAX_CONCURRENT_TRANSCODES = 2;
const activeProcs = new Set<ChildProcessWithoutNullStreams>();

function getManagedFfmpegPath(): string {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'ffmpeg.exe' : 'ffmpeg';
  const base = process.env.LUMINA_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(base, 'bin', binName);
}

async function probeFfmpeg(bin: string): Promise<boolean> {
  try {
    await execFileAsync(bin, ['-version'], { timeout: 3500 });
    return true;
  } catch {
    return false;
  }
}

/** 检测托管目录或系统 PATH 中是否存在可用 ffmpeg（带 10 分钟缓存） */
export async function resolveFfmpegBinary(): Promise<string | null> {
  const now = Date.now();
  if (cachedFfmpeg !== undefined) {
    if (cachedFfmpeg && now - cachedFfmpeg.checkedAt < CACHE_TTL_MS) {
      return cachedFfmpeg.bin;
    }
    if (cachedFfmpeg === null) {
      // 未安装时 60 秒后允许重检
      return null;
    }
  }

  const managed = getManagedFfmpegPath();
  if (fs.existsSync(managed) && (await probeFfmpeg(managed))) {
    cachedFfmpeg = { bin: managed, checkedAt: now };
    return managed;
  }

  const sysCmd = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  if (await probeFfmpeg(sysCmd)) {
    cachedFfmpeg = { bin: sysCmd, checkedAt: now };
    return sysCmd;
  }

  cachedFfmpeg = null;
  setTimeout(() => {
    if (cachedFfmpeg === null) cachedFfmpeg = undefined;
  }, 60_000).unref?.();
  return null;
}

export async function getFfmpegStatus(): Promise<FfmpegStatus> {
  const bin = await resolveFfmpegBinary();
  return {
    installed: Boolean(bin),
    binPath: bin || getManagedFfmpegPath(),
    platform: `${process.platform}/${os.arch()}`,
  };
}

function getFfmpegStaticAssetName(): string | null {
  const p = process.platform;
  const a = process.arch;
  if (p === 'win32') return a === 'ia32' ? 'ffmpeg-win32-ia32' : 'ffmpeg-win32-x64';
  if (p === 'darwin') return a === 'arm64' ? 'ffmpeg-darwin-arm64' : 'ffmpeg-darwin-x64';
  if (p === 'linux') return a === 'arm64' ? 'ffmpeg-linux-arm64' : 'ffmpeg-linux-x64';
  return null;
}

let installInFlight: Promise<FfmpegStatus> | null = null;

/** 一键下载单文件静态 ffmpeg 到应用数据目录（流式落盘 + 并发锁 + 多镜像加速） */
export async function installFfmpegBinary(): Promise<FfmpegStatus> {
  if (installInFlight) return installInFlight;
  installInFlight = runInstallFfmpeg().finally(() => {
    installInFlight = null;
  });
  return installInFlight;
}

async function runInstallFfmpeg(): Promise<FfmpegStatus> {
  const existing = await resolveFfmpegBinary();
  if (existing) {
    return { installed: true, binPath: existing, platform: `${process.platform}/${os.arch()}` };
  }
  const asset = getFfmpegStaticAssetName();
  if (!asset) {
    throw new Error(`暂不支持当前系统架构（${process.platform}/${process.arch}）自动安装，请手动安装 ffmpeg`);
  }

  const originUrl = `https://github.com/eugeneware/ffmpeg-static/releases/latest/download/${asset}`;
  const mirrors = [
    `https://gh-proxy.com/${originUrl}`,
    `https://ghfast.top/${originUrl}`,
    originUrl,
  ];

  const targetPath = getManagedFfmpegPath();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;

  let lastErr = '下载失败';
  for (const url of mirrors) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'LuminaTV/1.2',
          Accept: 'application/octet-stream',
        },
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok || !res.body) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const ws = fs.createWriteStream(tmpPath);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await pipeline(Readable.fromWeb(res.body as any), ws);
      const stat = fs.statSync(tmpPath);
      if (stat.size < 10_000_000) {
        try { fs.unlinkSync(tmpPath); } catch { /* 忽略 */ }
        lastErr = '下载文件不完整';
        continue;
      }
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpPath, 0o755);
      }
      const ok = await probeFfmpeg(tmpPath);
      if (!ok) {
        try { fs.unlinkSync(tmpPath); } catch { /* 忽略 */ }
        lastErr = '下载的二进制文件校验失败';
        continue;
      }
      fs.renameSync(tmpPath, targetPath);
      cachedFfmpeg = { bin: targetPath, checkedAt: Date.now() };
      return {
        installed: true,
        binPath: targetPath,
        platform: `${process.platform}/${os.arch()}`,
      };
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* 忽略 */ }
      lastErr = err instanceof Error ? err.message : '网络异常';
    }
  }
  throw new Error(`自动安装 ffmpeg 失败：${lastErr}`);
}

/**
 * 启动 ffmpeg 实时流转封装/轻转码，直接通过 stdout 输出低延迟 HTTP-FLV 流（零磁盘 IO）：
 * - mode === 'audio'：H.264 视频零拷贝直通（-c:v copy），仅将 MP2/AC-3 音轨实时转为 AAC（CPU < 2%）
 * - mode === 'full' ：将 MPEG-2 / AVS+ / H.265 实时零延迟转为 H.264 + AAC
 */
export function spawnLiveTranscode(
  ffmpegBin: string,
  targetUrl: string,
  mode: LiveTranscodeMode
): ChildProcessWithoutNullStreams {
  // 超过并发上限时，优先淘汰最早的一路旧转码，确保最新换台总是可用
  if (activeProcs.size >= MAX_CONCURRENT_TRANSCODES) {
    const oldest = activeProcs.values().next().value;
    if (oldest) {
      try { oldest.kill('SIGKILL'); } catch { /* 忽略 */ }
      activeProcs.delete(oldest);
    }
  }

  const ua =
    process.env.USER_AGENT ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

  let refererHeader = '';
  try {
    refererHeader = `Referer: ${new URL(targetUrl).origin}/\r\n`;
  } catch { /* 忽略 */ }

  const isHls = /\.m3u8(\?|$)/i.test(targetUrl);
  const inputArgs = [
    '-hide_banner',
    '-loglevel', 'error',
    '-user_agent', ua,
    ...(refererHeader ? ['-headers', refererHeader] : []),
    ...(isHls
      ? ['-http_persistent', '0']
      : ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '3']),
    '-rw_timeout', '12000000',
    '-thread_queue_size', '512',
    '-fflags', '+genpts+discardcorrupt',
    '-analyzeduration', '2000000',
    '-probesize', '2000000',
    '-i', targetUrl,
  ];

  const codecArgs =
    mode === 'audio'
      ? [
          '-map', '0:v:0?',
          '-map', '0:a:0?',
          '-c:v', 'copy',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-ac', '2',
          '-ar', '44100',
        ]
      : [
          '-map', '0:v:0?',
          '-map', '0:a:0?',
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-tune', 'zerolatency',
          '-pix_fmt', 'yuv420p',
          '-crf', '24',
          '-maxrate', '3500k',
          '-bufsize', '7000k',
          '-g', '50',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-ac', '2',
          '-ar', '44100',
        ];

  const outputArgs = [
    '-max_muxing_queue_size', '1024',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    'pipe:1',
  ];

  const proc = spawn(ffmpegBin, [...inputArgs, ...codecArgs, ...outputArgs], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  activeProcs.add(proc);
  const cleanup = () => {
    activeProcs.delete(proc);
  };
  proc.once('exit', cleanup);
  proc.once('error', cleanup);
  return proc;
}
