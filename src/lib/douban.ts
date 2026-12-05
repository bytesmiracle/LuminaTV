import type { DoubanItem } from './types';
import { fetchUpstream, getCache, setCache } from './fetch-utils';

/**
 * 豆瓣推荐数据获取（服务端直连，带内存缓存与降级链）。
 * 旧版在浏览器里经公共 CORS 代理请求豆瓣（隐私差且不稳定），
 * 重构后由服务端直连，仅在直连被拒时降级到公共代理。
 */

const DOUBAN_API = 'https://movie.douban.com/j/search_subjects';
const DOUBAN_DISCOVER_API = 'https://movie.douban.com/j/new_search_subjects';
const CACHE_TTL = 10 * 60 * 1000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

interface DoubanRawSubject {
  id: string;
  title: string;
  cover: string;
  rate: string;
  url?: string;
}

export type DoubanDiscoverSort = 'U' | 'T' | 'S' | 'R';

export interface DoubanDiscoverParams {
  /** 大类：电影 / 电视剧 / 动漫 / 综艺 / 纪录片 */
  category: string;
  /** 类型（支持逗号分隔多选，如 "科幻,动作"） */
  genres?: string;
  /** 地区（如 "美国" / "中国大陆" / "日本"） */
  countries?: string;
  /** 年代区间（如 "2026,2026" / "2024,2026" / "1990,1999"） */
  yearRange?: string;
  /** 排序：U=近期热门 T=标记最多 S=评分最高 R=最新上映 */
  sort?: DoubanDiscoverSort;
  /** 评分区间，默认 "0,10" */
  range?: string;
  /** 分页偏移（豆瓣每页固定返回 20 条） */
  start?: number;
}

export interface DoubanDiscoverResult {
  items: DoubanItem[];
  hasMore: boolean;
}

function fallbackProxies(): string[] {
  const proxies: string[] = [];
  if (process.env.FALLBACK_CORS_PROXY) proxies.push(process.env.FALLBACK_CORS_PROXY);
  return proxies;
}

export async function fetchDoubanRecommend(
  type: 'movie' | 'tv',
  tag: string,
  pageStart: number,
  pageSize: number,
  scoreRange?: string
): Promise<DoubanItem[]> {
  const rangePart = scoreRange ? `&range=${encodeURIComponent(scoreRange)}` : '';
  const cacheKey = `douban:${type}:${tag}:${pageStart}:${pageSize}:${scoreRange || ''}`;
  const cached = getCache<DoubanItem[]>(cacheKey);
  if (cached) return cached;

  const target = `${DOUBAN_API}?type=${type}&tag=${encodeURIComponent(tag)}&sort=recommend&page_limit=${pageSize}&page_start=${pageStart}${rangePart}`;

  let raw: DoubanRawSubject[] | undefined;

  // 1) 服务端直连
  try {
    const res = await fetchUpstream(target, {
      timeoutMs: 8000,
      headers: { 'User-Agent': UA, Referer: 'https://movie.douban.com/', Accept: 'application/json' },
    });
    if (res.ok) {
      const data = (await res.json()) as { subjects?: DoubanRawSubject[] };
      raw = data.subjects;
    }
  } catch {
    // 忽略，走降级
  }

  // 2) 降级：经 FALLBACK_CORS_PROXY
  if (!raw) {
    for (const proxy of fallbackProxies()) {
      try {
        const res = await fetchUpstream(proxy + encodeURIComponent(target), {
          timeoutMs: 8000,
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const data = (await res.json()) as { subjects?: DoubanRawSubject[] };
          raw = data.subjects;
          if (raw) break;
        }
      } catch {
        // 继续尝试下一个
      }
    }
  }

  if (!raw) throw new Error('豆瓣推荐获取失败');

  const items: DoubanItem[] = raw.map((s) => ({
    id: s.id,
    title: s.title,
    cover: s.cover,
    rating: s.rate && s.rate !== '0' ? s.rate : undefined,
    isTv: type === 'tv',
  }));

  setCache(cacheKey, items, CACHE_TTL);
  return items;
}

/** 单次拉取豆瓣 new_search_subjects 的一页（固定 20 条） */
async function fetchDoubanDiscoverPage(
  baseParams: { category: string; sort: DoubanDiscoverSort; range: string; genres: string; countries: string; yearRange: string },
  start: number
): Promise<DoubanRawSubject[] | undefined> {
  const sp = new URLSearchParams({
    sort: baseParams.sort,
    range: baseParams.range,
    tags: baseParams.category,
    start: String(start),
  });
  if (baseParams.genres) sp.set('genres', baseParams.genres);
  if (baseParams.countries) sp.set('countries', baseParams.countries);
  if (baseParams.yearRange) sp.set('year_range', baseParams.yearRange);

  const target = `${DOUBAN_DISCOVER_API}?${sp.toString()}`;
  try {
    const res = await fetchUpstream(target, {
      timeoutMs: 8000,
      headers: { 'User-Agent': UA, Referer: 'https://movie.douban.com/', Accept: 'application/json' },
    });
    if (res.ok) {
      const data = (await res.json()) as { data?: DoubanRawSubject[] };
      if (Array.isArray(data.data)) return data.data;
    }
  } catch {
    // 忽略，走降级
  }

  for (const proxy of fallbackProxies()) {
    try {
      const res = await fetchUpstream(proxy + encodeURIComponent(target), {
        timeoutMs: 8000,
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const data = (await res.json()) as { data?: DoubanRawSubject[] };
        if (Array.isArray(data.data)) return data.data;
      }
    } catch {
      // 继续尝试下一个
    }
  }
  return undefined;
}

/**
 * 豆瓣多维组合筛选（movie.douban.com/j/new_search_subjects）：
 * 豆瓣单页固定 20 条，此处每次并发拉 2 页（start 与 start+20）合并去重，每页返回 40 部。
 */
export async function fetchDoubanDiscover(params: DoubanDiscoverParams): Promise<DoubanDiscoverResult> {
  const category = params.category || '电影';
  const sort: DoubanDiscoverSort = params.sort && ['U', 'T', 'S', 'R'].includes(params.sort) ? params.sort : 'U';
  const range = params.range || '0,10';
  const start = Math.max(0, params.start || 0);
  const genres = params.genres?.trim() || '';
  const countries = params.countries?.trim() || '';
  const yearRange = params.yearRange?.trim() || '';

  const cacheKey = `douban:discover40:${category}:${genres}:${countries}:${yearRange}:${sort}:${range}:${start}`;
  const cached = getCache<DoubanDiscoverResult>(cacheKey);
  if (cached) return cached;

  const base = { category, sort, range, genres, countries, yearRange };
  const [page1, page2] = await Promise.all([
    fetchDoubanDiscoverPage(base, start),
    fetchDoubanDiscoverPage(base, start + 20),
  ]);

  if (!page1 && !page2) throw new Error('豆瓣片库筛选获取失败');

  const isTv = category !== '电影';
  const seen = new Set<string>();
  const items: DoubanItem[] = [];
  for (const s of [...(page1 ?? []), ...(page2 ?? [])]) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    items.push({
      id: s.id,
      title: s.title,
      cover: s.cover,
      rating: s.rate && s.rate !== '0' ? s.rate : undefined,
      isTv,
    });
  }

  const result: DoubanDiscoverResult = {
    items,
    hasMore: (page2?.length ?? 0) >= 20,
  };
  setCache(cacheKey, result, CACHE_TTL);
  return result;
}
