import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchDoubanDiscover, fetchDoubanRecommend, type DoubanDiscoverSort } from '@/lib/douban';

export const runtime = 'nodejs';

const VALID_SORTS = new Set<DoubanDiscoverSort>(['U', 'T', 'S', 'R']);

/** 豆瓣推荐 / 多维片库筛选：服务端直连 + 缓存，替代旧版浏览器经公共 CORS 代理的方案 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const url = new URL(req.url);
  if (url.searchParams.get('mode') === 'discover') {
    const category = (url.searchParams.get('category') || '电影').slice(0, 20);
    const genres = (url.searchParams.get('genres') || '').slice(0, 60) || undefined;
    const countries = (url.searchParams.get('countries') || '').slice(0, 40) || undefined;
    const yearRange = (url.searchParams.get('yearRange') || '').slice(0, 20) || undefined;
    const rawSort = (url.searchParams.get('sort') || 'U') as DoubanDiscoverSort;
    const sort: DoubanDiscoverSort = VALID_SORTS.has(rawSort) ? rawSort : 'U';
    const range = (url.searchParams.get('range') || '0,10').slice(0, 20);
    const start = Math.max(0, parseInt(url.searchParams.get('start') || '0', 10) || 0);

    try {
      const result = await fetchDoubanDiscover({
        category,
        genres,
        countries,
        yearRange,
        sort,
        range,
        start,
      });
      return NextResponse.json(result);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : '豆瓣片库筛选获取失败' },
        { status: 502 }
      );
    }
  }

  const type = url.searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tag = (url.searchParams.get('tag') || '热门').slice(0, 20);
  const pageStart = Math.max(0, parseInt(url.searchParams.get('pageStart') || '0', 10) || 0);
  const pageSize = Math.min(50, Math.max(1, parseInt(url.searchParams.get('pageSize') || '25', 10) || 25));
  const scoreRange = url.searchParams.get('range') || undefined;

  try {
    const items = await fetchDoubanRecommend(type, tag, pageStart, pageSize, scoreRange);
    return NextResponse.json({ items });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '豆瓣推荐获取失败' },
      { status: 502 }
    );
  }
}
