import { NextRequest, NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { getCache, setCache } from '@/lib/fetch-utils';
import { readTextWithLimit } from '@/lib/upstream-limits';
import type { DoubanItem } from '@/lib/types';

export const runtime = 'nodejs';

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const ALLOWED_PLATFORMS = new Set([
  '腾讯视频',
  '爱奇艺',
  '优酷',
  '芒果TV',
  '哔哩哔哩',
  'Netflix',
]);

const CACHE_TTL_MS = 10 * 60_000;

interface RexxarRecommendItem {
  id?: string;
  type?: string;
  title?: string;
  pic?: { normal?: string; large?: string };
  rating?: { value?: number };
}

/**
 * 各大视频平台热播剧 / 热播电影接口（经豆瓣公开 rexxar 平台筛选，免 Key）：
 * GET /api/platform-hot?platform=腾讯视频&kind=tv|movie&sort=U|R|S&start=0&count=24
 */
export async function GET(req: NextRequest) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = req.nextUrl.searchParams;
  const platform = (sp.get('platform') || '腾讯视频').trim();
  if (!ALLOWED_PLATFORMS.has(platform)) {
    return jsonError(`不支持的平台: ${platform.slice(0, 20)}`, 400);
  }

  const kind: 'tv' | 'movie' = sp.get('kind') === 'movie' ? 'movie' : 'tv';
  const rawSort = sp.get('sort') || 'U';
  const sort = rawSort === 'R' || rawSort === 'S' ? rawSort : 'U';
  const start = Math.max(0, Math.min(400, Math.floor(Number(sp.get('start')) || 0)));
  const count = Math.max(8, Math.min(40, Math.floor(Number(sp.get('count')) || 24)));

  const cacheKey = `platform-hot:${platform}:${kind}:${sort}:${start}:${count}`;
  const cached = getCache<{ items: DoubanItem[]; hasMore: boolean }>(cacheKey);
  if (cached) return NextResponse.json(cached);

  const selectedCategories = encodeURIComponent(JSON.stringify({ 平台: platform }));
  const url =
    `https://m.douban.com/rexxar/api/v2/${kind}/recommend` +
    `?refresh=0&start=${start}&count=${count}&selected_categories=${selectedCategories}` +
    `&uncollect=false&tags=${encodeURIComponent(platform)}&sort=${sort}`;

  try {
    const timeout = AbortSignal.timeout(8_000);
    const signal = typeof AbortSignal.any === 'function' ? AbortSignal.any([req.signal, timeout]) : timeout;
    const res = await fetch(url, {
      headers: {
        'User-Agent': MOBILE_UA,
        Referer: 'https://movie.douban.com/explore',
      },
      signal,
    });
    if (!res.ok) {
      return jsonError(`平台热播获取失败 (${res.status})`, 502);
    }

    const text = await readTextWithLimit(res, 512 * 1024, '平台热播');
    const json = JSON.parse(text) as { items?: RexxarRecommendItem[]; total?: number };
    const rawItems = Array.isArray(json.items) ? json.items : [];

    const seen = new Set<string>();
    const items: DoubanItem[] = [];
    for (const it of rawItems) {
      if (it.type !== 'movie' && it.type !== 'tv') continue;
      if (!it.id || !it.title || seen.has(it.id)) continue;
      seen.add(it.id);
      const rate = typeof it.rating?.value === 'number' && it.rating.value > 0 ? it.rating.value.toFixed(1) : undefined;
      items.push({
        id: String(it.id),
        title: it.title.trim(),
        cover: it.pic?.normal || it.pic?.large || '',
        rating: rate,
        isTv: it.type === 'tv',
      });
    }

    const total = typeof json.total === 'number' ? json.total : 0;
    const hasMore = items.length >= Math.min(count, 10) && (total === 0 || start + count < total);
    const result = { items, hasMore };
    if (items.length > 0) setCache(cacheKey, result, CACHE_TTL_MS);

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '平台热播获取失败', 502);
  }
}
