import { NextResponse } from 'next/server';
import { getCache, setCache } from '@/lib/fetch-utils';
import {
  BGM_CATEGORIES,
  SFX_CATEGORIES,
  parseMixkitHtml,
  resolveMaterialEnglishQuery,
  type MaterialAudioItem,
  type MaterialKind,
} from '@/lib/royalty-free-audio';

export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const kind: MaterialKind = sp.get('kind') === 'sfx' ? 'sfx' : 'bgm';
  const catId = (sp.get('cat') || '').trim();
  const rawQuery = (sp.get('q') || '').trim().slice(0, 60);
  const forceRefresh = sp.get('refresh') === '1';

  const categories = kind === 'sfx' ? SFX_CATEGORIES : BGM_CATEGORIES;
  const selectedCat = categories.find((c) => c.id === catId) ?? categories[0];

  const translatedQ = rawQuery ? await resolveMaterialEnglishQuery(rawQuery) : '';
  const slug = translatedQ
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .trim()
    .replace(/\s+/g, '-');

  const targetUrl = rawQuery
    ? slug
      ? kind === 'sfx'
        ? `https://mixkit.co/free-sound-effects/discover/${encodeURIComponent(slug)}/`
        : `https://mixkit.co/free-stock-music/discover/${encodeURIComponent(slug)}/`
      : ''
    : `https://mixkit.co${selectedCat.path}`;

  if (rawQuery && !targetUrl) {
    return NextResponse.json({
      list: [],
      translatedQuery: undefined,
      category: selectedCat,
    });
  }

  const cacheKey = `music-materials-v2:${kind}:${rawQuery ? `q:${slug}` : selectedCat.id}`;
  const cached = forceRefresh ? null : getCache<MaterialAudioItem[]>(cacheKey);
  if (cached && cached.length > 0) {
    return NextResponse.json({
      list: cached,
      translatedQuery: translatedQ || undefined,
      category: selectedCat,
    });
  }

  try {
    const res = await fetch(targetUrl, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(9000),
    });

    const html = res.ok ? await res.text() : '';
    const list = html ? parseMixkitHtml(html, kind, rawQuery ? `搜索：${rawQuery}` : selectedCat.label) : [];

    if (list.length > 0) {
      setCache(cacheKey, list, 30 * 60 * 1000);
    }

    return NextResponse.json({
      list,
      translatedQuery: translatedQ || undefined,
      category: selectedCat,
    });
  } catch (err) {
    return NextResponse.json(
      {
        list: [],
        error: err instanceof Error ? err.message : '素材库加载失败，请稍后重试',
      },
      { status: 502 }
    );
  }
}
