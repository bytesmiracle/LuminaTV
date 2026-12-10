import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { fetchWithSafeRedirects, getCache, setCache } from '@/lib/fetch-utils';

export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PIC_CACHE_TTL = 24 * 60 * 60 * 1000;
const SAFE_RASTER_IMAGE_RE = /^image\/(jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)\b/i;

/** 把网易云 90y90 / 130y130 模糊缩略图自动升级为 600x600 超清原图 */
function upgradeCoverUrl(url: string): string {
  let out = url.replace(/^http:\/\//i, 'https://');
  if (/music\.126\.net/i.test(out)) {
    if (/[?&]param=\d+y\d+/i.test(out)) {
      out = out.replace(/([?&]param=)\d+y\d+/i, '$1600y600');
    } else {
      out += (out.includes('?') ? '&' : '?') + 'param=600y600';
    }
  }
  if (/mzstatic\.com/i.test(out)) {
    out = out.replace(/\/\d+x\d+bb\./i, '/600x600bb.');
  }
  return out;
}

async function fetchHdImageBytes(rawUrl: string): Promise<{ buf: ArrayBuffer; ct: string } | null> {
  const verdict = await checkUpstreamAllowed(rawUrl);
  if (!verdict.ok) return null;

  try {
    let targetUrl = upgradeCoverUrl(rawUrl);
    // 若是 Meting 跳转链接，先只探测 302 拿到真实网易云 CDN 地址，再把 90y90 改成 600y600 拉高清图！
    if (/meting/i.test(targetUrl)) {
      const probe = await fetch(targetUrl, {
        method: 'GET',
        headers: { 'User-Agent': UA },
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      const loc = probe.headers.get('location');
      if (loc && /^https?:\/\//.test(loc)) {
        targetUrl = upgradeCoverUrl(loc);
      }
    }

    const v2 = await checkUpstreamAllowed(targetUrl);
    if (!v2.ok) return null;

    const isBili = /(?:hdslb|bilibili)\.(?:com|cn)$/i.test(new URL(targetUrl).hostname);
    const { res } = await fetchWithSafeRedirects(targetUrl, {
      headers: {
        'User-Agent': UA,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5',
        ...(isBili ? { Referer: 'https://www.bilibili.com/' } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!SAFE_RASTER_IMAGE_RE.test(ct)) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 200) return null;
    return { buf, ct };
  } catch {
    return null;
  }
}

async function lookupItunesCover(query: string): Promise<string | null> {
  if (!query) return null;
  const cacheKey = `music-itunes-pic-hd:${query.toLowerCase()}`;
  const cached = getCache<{ url: string | null }>(cacheKey);
  if (cached) return cached.url;
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=1&country=CN`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: Array<{ artworkUrl100?: string }> };
    const art = data.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb') || null;
    setCache(cacheKey, { url: art }, PIC_CACHE_TTL);
    return art;
  } catch {
    return null;
  }
}

/**
 * 音乐高清封面代理（600x600 Retina）：
 * - 自动拦截 Meting 302 跳转并把网易云 param=90y90 升级为 param=600y600；
 * - 去除 Referer 防盗链并支持 Apple Music 600x600 兜底。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const sp = new URL(req.url).searchParams;
  const rawUrl = (sp.get('url') || '').trim();
  const q = (sp.get('q') || '').trim().slice(0, 80);

  let img: { buf: ArrayBuffer; ct: string } | null = null;
  if (rawUrl && /^https?:\/\//.test(rawUrl)) {
    img = await fetchHdImageBytes(rawUrl);
  }
  if (!img && q) {
    const itunesUrl = await lookupItunesCover(q);
    if (itunesUrl) {
      img = await fetchHdImageBytes(itunesUrl);
    }
  }

  if (!img) {
    return new NextResponse(null, { status: 404 });
  }

  return new NextResponse(img.buf, {
    status: 200,
    headers: {
      'Content-Type': img.ct,
      'Cache-Control': 'public, max-age=86400, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
