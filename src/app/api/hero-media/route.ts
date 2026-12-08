import { NextRequest, NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { readTextWithLimit } from '@/lib/upstream-limits';

export const dynamic = 'force-dynamic';

function combineSignal(req: NextRequest, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([req.signal, timeout]) : timeout;
}

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface HeroMediaResult {
  stillUrl: string | null;
  trailerUrl: string | null;
  intro: string | null;
  genres: string[];
  year: string | null;
}

interface CacheEntry {
  data: HeroMediaResult;
  expiresAt: number;
}

const CACHE_TTL_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 120;
const mediaCache = new Map<string, CacheEntry>();

function isAllowedDoubanVideoUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      (u.protocol === 'https:' || u.protocol === 'http:') &&
      /^[a-z0-9-]+\.doubanio\.com$/i.test(u.hostname) &&
      /\.(mp4|m4v|webm)(\?|$)/i.test(u.pathname + u.search)
    );
  } catch {
    return false;
  }
}

/**
 * 免 Key 首页大剧场媒体接口：
 * 1) GET /api/hero-media?id=<doubanId>&isTv=0|1
 *    从豆瓣公开 rexxar 接口拉取高清 16:9 横版剧照、官方预告片 MP4 链接、简介与类型标签。
 * 2) GET /api/hero-media?stream=<encoded_vt_doubanio_mp4>
 *    仅放行 vt*.doubanio.com 官方预告片域名，透传 Range 请求实现浏览器边下边播与自动缓存。
 */
export async function GET(req: NextRequest) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = req.nextUrl.searchParams;
  const streamUrl = sp.get('stream');

  // 模式 2：官方预告片 MP4 流式代理（严格白名单 + 重定向二次校验防 SSRF）
  if (streamUrl) {
    if (!isAllowedDoubanVideoUrl(streamUrl)) {
      return NextResponse.json({ error: '不支持的视频来源' }, { status: 400 });
    }
    try {
      const upstreamHeaders: Record<string, string> = {
        'User-Agent': DESKTOP_UA,
        Referer: 'https://m.douban.com/',
      };
      const range = req.headers.get('range');
      if (range) upstreamHeaders.Range = range;

      let targetUrl = streamUrl;
      let upstream: Response | null = null;
      for (let hop = 0; hop < 3; hop++) {
        const res = await fetch(targetUrl, {
          headers: upstreamHeaders,
          redirect: 'manual',
          // 视频流按客户端连接生命周期控制，不设固定总时长超时，避免播到一半被掐断刷屏
          signal: req.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc) return new NextResponse(null, { status: 502 });
          const nextUrl = new URL(loc, targetUrl).toString();
          if (!isAllowedDoubanVideoUrl(nextUrl)) {
            return NextResponse.json({ error: '不允许的重定向目标' }, { status: 403 });
          }
          targetUrl = nextUrl;
          continue;
        }
        upstream = res;
        break;
      }

      if (!upstream || (!upstream.ok && upstream.status !== 206) || !upstream.body) {
        return new NextResponse(null, { status: upstream?.status || 502 });
      }

      const outHeaders = new Headers();
      outHeaders.set('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
      outHeaders.set('Accept-Ranges', 'bytes');
      outHeaders.set('Cache-Control', 'public, max-age=3600');
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) outHeaders.set('Content-Length', contentLength);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) outHeaders.set('Content-Range', contentRange);

      return new NextResponse(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch {
      return new NextResponse(null, { status: 502 });
    }
  }

  // 模式 1：按豆瓣 ID 拉取高清横版剧照 + 预告片信息
  const id = (sp.get('id') || '').trim();
  if (!/^\d{4,12}$/.test(id)) {
    return NextResponse.json({ error: '无效的影片 ID' }, { status: 400 });
  }
  const isTv = sp.get('isTv') === '1' || sp.get('isTv') === 'true';
  const cacheKey = `${isTv ? 'tv' : 'movie'}:${id}`;

  const hit = mediaCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return NextResponse.json(hit.data, {
      headers: { 'Cache-Control': 'public, max-age=600' },
    });
  }

  const kind = isTv ? 'tv' : 'movie';
  const fallbackKind = isTv ? 'movie' : 'tv';

  function makeHeaders(subjectKind: 'movie' | 'tv') {
    return {
      'User-Agent': MOBILE_UA,
      Referer: `https://m.douban.com/${subjectKind}/subject/${id}/`,
    };
  }

  async function fetchSubject(subjectKind: 'movie' | 'tv') {
    const res = await fetch(`https://m.douban.com/rexxar/api/v2/${subjectKind}/${id}`, {
      headers: makeHeaders(subjectKind),
      signal: combineSignal(req, 8_000),
    });
    if (!res.ok) return null;
    const text = await readTextWithLimit(res, 256 * 1024, '豆瓣详情');
    return JSON.parse(text) as {
      intro?: string;
      year?: string;
      genres?: string[];
      trailers?: Array<{ video_url?: string; cover_url?: string }>;
    };
  }

  async function fetchLandscapeStill(subjectKind: 'movie' | 'tv'): Promise<string | null> {
    const res = await fetch(
      `https://m.douban.com/rexxar/api/v2/${subjectKind}/${id}/photos?count=16&type=S`,
      {
        headers: makeHeaders(subjectKind),
        signal: combineSignal(req, 8_000),
      }
    );
    if (!res.ok) return null;
    const text = await readTextWithLimit(res, 256 * 1024, '豆瓣剧照');
    const json = JSON.parse(text) as {
      photos?: Array<{
        image?: {
          large?: { url?: string; width?: number; height?: number };
          normal?: { url?: string; width?: number; height?: number };
        };
      }>;
    };
    const photos = json.photos || [];
    // 优先挑选横向高宽比接近 16:9 且分辨率高的剧照
    let bestUrl: string | null = null;
    let bestScore = -1;
    for (const p of photos) {
      const img = p.image?.large?.url ? p.image.large : p.image?.normal;
      if (!img?.url || !img.width || !img.height) continue;
      if (img.width <= img.height * 1.15) continue;
      const ratio = img.width / img.height;
      const ratioFit = 1 - Math.min(0.6, Math.abs(ratio - 16 / 9) / 2);
      const score = img.width * ratioFit;
      if (score > bestScore) {
        bestScore = score;
        bestUrl = img.url;
      }
    }
    return bestUrl;
  }

  try {
    // 并发拉取详情与剧照，将等待时间减半；首类型未命中时再回退另一类型
    const [initialSubject, initialStill] = await Promise.all([
      fetchSubject(kind).catch(() => null),
      fetchLandscapeStill(kind).catch(() => null),
    ]);

    let subject = initialSubject;
    let stillFromPhotos = initialStill;
    if (!subject && !stillFromPhotos) {
      [subject, stillFromPhotos] = await Promise.all([
        fetchSubject(fallbackKind).catch(() => null),
        fetchLandscapeStill(fallbackKind).catch(() => null),
      ]);
    } else if (!stillFromPhotos) {
      stillFromPhotos = await fetchLandscapeStill(fallbackKind).catch(() => null);
    }

    const firstTrailer = subject?.trailers?.find((t) => t.video_url && isAllowedDoubanVideoUrl(t.video_url));
    const trailerCover =
      subject?.trailers?.find((t) => t.cover_url)?.cover_url || null;

    const rawIntro = (subject?.intro || '').replace(/\s+/g, ' ').trim();
    const data: HeroMediaResult = {
      stillUrl: stillFromPhotos || trailerCover,
      trailerUrl: firstTrailer?.video_url || null,
      intro: rawIntro ? (rawIntro.length > 96 ? `${rawIntro.slice(0, 96)}…` : rawIntro) : null,
      genres: Array.isArray(subject?.genres) ? subject.genres.slice(0, 3) : [],
      year: subject?.year || null,
    };

    const hasMedia = Boolean(data.stillUrl || data.trailerUrl || data.intro);
    if (hasMedia) {
      if (mediaCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = mediaCache.keys().next().value;
        if (oldestKey) mediaCache.delete(oldestKey);
      }
      mediaCache.set(cacheKey, { data, expiresAt: Date.now() + CACHE_TTL_MS });
    }

    return NextResponse.json(data, {
      headers: { 'Cache-Control': hasMedia ? 'public, max-age=600' : 'no-store' },
    });
  } catch {
    return NextResponse.json(
      { stillUrl: null, trailerUrl: null, intro: null, genres: [], year: null } satisfies HeroMediaResult,
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
