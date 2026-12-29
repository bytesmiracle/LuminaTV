import { isAdultContentItem } from './adult-filter';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import {
  BILI_UA,
  cleanBiliTitle,
  formatBiliDuration,
  getBiliAnonCookie,
  isValidBvid,
  normalizeBiliCover,
} from './recap-bili';
import {
  BILI_HUB_CATEGORIES,
  type BiliHubCategoryId,
  type BiliHubItem,
  type BiliHubResponse,
} from './bili-hub-types';

const BILI_HUB_TTL_MS = 5 * 60 * 1000;

export function normalizeBiliHubCategory(raw: unknown): BiliHubCategoryId {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return BILI_HUB_CATEGORIES.some((c) => c.id === s) ? (s as BiliHubCategoryId) : 'popular';
}

interface BiliRawVideo {
  bvid?: string;
  title?: string;
  pic?: string;
  owner?: { name?: string };
  author?: string;
  duration?: number | string;
  stat?: { view?: number };
  play?: number;
  pubdate?: number;
  tname?: string;
  desc?: string;
  description?: string;
}

function mapRawToItem(raw: BiliRawVideo): BiliHubItem | null {
  const bvid = String(raw.bvid || '').trim();
  if (!isValidBvid(bvid)) return null;
  const title = cleanBiliTitle(String(raw.title || ''));
  if (!title) return null;
  const tname = String(raw.tname || '').trim();
  const desc = cleanBiliTitle(String(raw.desc || raw.description || '')).slice(0, 140);
  if (isAdultContentItem({ name: title, typeName: tname })) return null;
  return {
    bvid,
    title,
    cover: normalizeBiliCover(String(raw.pic || '')),
    author: String(raw.owner?.name || raw.author || 'UP主').trim(),
    duration: formatBiliDuration(raw.duration),
    playCount: Number(raw.stat?.view ?? raw.play ?? 0) || 0,
    pubDate: Number(raw.pubdate || 0) || 0,
    tname,
    desc,
  };
}

const BILI_HEADERS = {
  'User-Agent': BILI_UA,
  Referer: 'https://www.bilibili.com/',
  Origin: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
};

async function fetchBiliJson<T>(url: string, timeoutMs = 8000, cookie?: string): Promise<T> {
  const headers: Record<string, string> = cookie
    ? { ...BILI_HEADERS, Cookie: cookie }
    : BILI_HEADERS;
  const res = await fetchUpstream(url, { timeoutMs, headers });
  if (!res.ok) throw new Error(`B站接口 HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function fetchBiliHubList(opts: {
  category?: BiliHubCategoryId;
  query?: string;
  page?: number;
}): Promise<BiliHubResponse> {
  const category = normalizeBiliHubCategory(opts.category);
  const query = (opts.query || '').trim();
  const page = Math.max(1, Math.min(10, Number(opts.page) || 1));

  const cacheKey = `bili-hub:v1:${category}:${query.toLowerCase()}:${page}`;
  const hit = getCache<BiliHubResponse>(cacheKey);
  if (hit) return hit;

  let items: BiliHubItem[] = [];
  let hasMore = false;
  let weeklyLabel: string | undefined;

  if (query) {
    // 关键词搜索（携带匿名 buvid3 Cookie 防止 -352 风控）
    const cookie = await getBiliAnonCookie();
    const sp = new URLSearchParams({
      search_type: 'video',
      keyword: query,
      page: String(page),
      page_size: '24',
      order: 'totalrank',
    });
    const data = await fetchBiliJson<{
      code?: number;
      data?: { result?: BiliRawVideo[]; numPages?: number };
    }>(`https://api.bilibili.com/x/web-interface/search/type?${sp.toString()}`, 8000, cookie);
    const list = data?.data?.result ?? [];
    items = list.map(mapRawToItem).filter((x): x is BiliHubItem => x !== null);
    hasMore = page < Math.min(10, Number(data?.data?.numPages || 1));
  } else if (category === 'popular') {
    const data = await fetchBiliJson<{
      code?: number;
      data?: { list?: BiliRawVideo[]; no_more?: boolean };
    }>(`https://api.bilibili.com/x/web-interface/popular?pn=${page}&ps=24`);
    const list = data?.data?.list ?? [];
    items = list.map(mapRawToItem).filter((x): x is BiliHubItem => x !== null);
    hasMore = !data?.data?.no_more && items.length >= 12;
  } else if (category === 'weekly') {
    const cookie = await getBiliAnonCookie();
    const seriesList = await fetchBiliJson<{
      data?: { list?: Array<{ number: number; name?: string; subject?: string }> };
    }>('https://api.bilibili.com/x/web-interface/popular/series/list', 8000, cookie);
    const latest = seriesList?.data?.list?.[0];
    if (latest?.number) {
      weeklyLabel = latest.name || `第 ${latest.number} 期`;
      const one = await fetchBiliJson<{
        data?: { list?: BiliRawVideo[] };
      }>(`https://api.bilibili.com/x/web-interface/popular/series/one?number=${latest.number}`, 8000, cookie);
      const list = one?.data?.list ?? [];
      items = list.map(mapRawToItem).filter((x): x is BiliHubItem => x !== null);
    }
    // 兜底：若 B 站风控拦截每周必看单期接口，自动回退全站综合排行榜
    if (items.length === 0) {
      const fallback = await fetchBiliJson<{
        data?: { list?: BiliRawVideo[] };
      }>('https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all', 8000, cookie);
      items = (fallback?.data?.list ?? [])
        .slice(0, 48)
        .map(mapRawToItem)
        .filter((x): x is BiliHubItem => x !== null);
    }
    hasMore = false;
  } else {
    const meta = BILI_HUB_CATEGORIES.find((c) => c.id === category);
    const rid = meta?.rid ?? 0;
    const data = await fetchBiliJson<{
      code?: number;
      data?: { list?: BiliRawVideo[] };
    }>(`https://api.bilibili.com/x/web-interface/ranking/v2?rid=${rid}&type=all`);
    const list = data?.data?.list ?? [];
    items = list
      .slice(0, 48)
      .map(mapRawToItem)
      .filter((x): x is BiliHubItem => x !== null);
    hasMore = false;
  }

  const out: BiliHubResponse = {
    items,
    page,
    hasMore,
    category,
    query,
    ...(weeklyLabel ? { weeklyLabel } : {}),
  };
  if (items.length > 0) setCache(cacheKey, out, BILI_HUB_TTL_MS);
  return out;
}
