import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { BILI_UA, isValidBvid, resolveBiliMp4Url } from '@/lib/recap-bili';

export const runtime = 'nodejs';

const MAX_OPEN_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * 浏览器 `<video>` 常发开放式 `Range: bytes=0-` 或 `bytes=12345-`，
 * 若原样转发给 B 站 CDN，单条长连接传 500MB~1.5GB 容易触发 CDN 中途断流或前端过度缓存。
 * 将开放式 Range 裁剪为 4MB 分块（显式 `start-end` 原样透传），既秒拖又省内存。
 */
function normalizeUpstreamRange(rawRange: string | null): string | null {
  if (!rawRange) return null;
  const m = /^bytes=(\d+)-(\d*)$/i.exec(rawRange.trim());
  if (!m) return rawRange;
  const start = Number.parseInt(m[1], 10);
  if (!Number.isFinite(start) || start < 0) return rawRange;
  if (m[2]) return rawRange;
  return `bytes=${start}-${start + MAX_OPEN_RANGE_CHUNK_BYTES - 1}`;
}

async function fetchBiliMediaStream(
  req: Request,
  bvid: string,
  cid: string,
  method: 'GET' | 'HEAD'
): Promise<Response> {
  const range = method === 'GET' ? normalizeUpstreamRange(req.headers.get('range')) : req.headers.get('range');
  const buildHeaders = (): Record<string, string> => ({
    'User-Agent': BILI_UA,
    Referer: `https://www.bilibili.com/video/${bvid}/`,
    Origin: 'https://www.bilibili.com',
    ...(range ? { Range: range } : {}),
  });

  let mediaUrl = await resolveBiliMp4Url(bvid, cid, { signal: req.signal });
  let upstream = await fetch(mediaUrl, {
    method,
    headers: buildHeaders(),
    redirect: 'follow',
    signal: req.signal,
  });

  if (upstream.status === 403 || upstream.status === 410) {
    mediaUrl = await resolveBiliMp4Url(bvid, cid, { signal: req.signal, forceRefresh: true });
    upstream = await fetch(mediaUrl, {
      method,
      headers: buildHeaders(),
      redirect: 'follow',
      signal: req.signal,
    });
  }

  if (!upstream.ok && upstream.status !== 206) {
    return new NextResponse(`媒体流不可用 (HTTP ${upstream.status})`, { status: 502 });
  }

  const outHeaders = new Headers();
  outHeaders.set('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
  outHeaders.set('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) outHeaders.set('Content-Length', contentLength);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) outHeaders.set('Content-Range', contentRange);
  outHeaders.set('Cache-Control', 'private, max-age=300');

  return new NextResponse(method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  });
}

async function handleStream(req: Request, method: 'GET' | 'HEAD') {
  const denied = await guardRequest(req);
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const bvid = (searchParams.get('bvid') || '').trim();
  const cid = (searchParams.get('cid') || '').trim();
  if (!isValidBvid(bvid) || !/^\d{1,20}$/.test(cid)) {
    return new NextResponse('缺少有效的 bvid / cid 参数', { status: 400 });
  }

  try {
    return await fetchBiliMediaStream(req, bvid, cid, method);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return new NextResponse(null, { status: 499 });
    }
    const message = err instanceof Error ? err.message : '播放流加载失败';
    return new NextResponse(message, { status: 502 });
  }
}

export async function GET(req: Request) {
  return handleStream(req, 'GET');
}

export async function HEAD(req: Request) {
  return handleStream(req, 'HEAD');
}
