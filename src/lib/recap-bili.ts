import { isAdultContentItem } from './adult-filter';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import { checkUpstreamAllowed } from './ssrf';
import type { VideoDetail } from './types';
import {
  BILI_RECAP_SOURCE_KEY,
  BILI_RECAP_SOURCE_NAME,
  RECAP_CATEGORIES,
  RECAP_DURATION_OPTIONS,
  RECAP_SORT_OPTIONS,
  type RecapCategoryId,
  type RecapCategoryMeta,
  type RecapDurationFilter,
  type RecapListResponse,
  type RecapSortOrder,
  type RecapVideoItem,
} from './recap-types';

export {
  BILI_RECAP_SOURCE_KEY,
  BILI_RECAP_SOURCE_NAME,
  RECAP_CATEGORIES,
  RECAP_DURATION_OPTIONS,
  RECAP_SORT_OPTIONS,
  type RecapCategoryId,
  type RecapCategoryMeta,
  type RecapDurationFilter,
  type RecapListResponse,
  type RecapSortOrder,
  type RecapVideoItem,
};

export const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BILI_BVID_RE = /^BV[0-9A-Za-z]{8,14}$/;
const BILI_COOKIE_CACHE_KEY = 'bili:anon-cookie:v1';
const BILI_COOKIE_TTL_MS = 6 * 60 * 60 * 1000;
const BILI_LIST_TTL_MS = 5 * 60 * 1000;
const BILI_DETAIL_TTL_MS = 15 * 60 * 1000;
const BILI_PLAYURL_TTL_MS = 20 * 60 * 1000;

export function isValidBvid(raw: string): boolean {
  return BILI_BVID_RE.test(raw.trim());
}

export function normalizeRecapCategory(raw: unknown): RecapCategoryId {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return RECAP_CATEGORIES.some((c) => c.id === s) ? (s as RecapCategoryId) : 'all';
}

export function normalizeRecapDuration(raw: unknown): RecapDurationFilter {
  if (raw === '3' || raw === '0' || raw === '4') return raw;
  return '4';
}

export function normalizeRecapSort(raw: unknown): RecapSortOrder {
  if (raw === 'pubdate' || raw === 'click' || raw === 'totalrank') return raw;
  return 'totalrank';
}

/** 清理 B 站搜索标题里的 <em class="keyword"> 高亮标签和常见 HTML 实体 */
export function cleanBiliTitle(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 统一 B 站封面地址为 https（B 站搜索接口常返回 //i0.hdslb.com/...） */
export function normalizeBiliCover(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('http://')) return `https://${s.slice(7)}`;
  return s;
}

/** 格式化 B 站返回的时长（支持 "127:7" 或 秒数）为 "2:07:07" / "45:08" */
export function formatBiliDuration(raw: string | number | undefined): string {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const totalSec = Math.floor(raw);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  const str = String(raw || '').trim();
  if (!str) return '';
  const parts = str.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return str;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (parts.length === 2) {
    const [mins, secs] = parts;
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return `${h}:${pad(m)}:${pad(secs)}`;
    }
    return `${mins}:${pad(secs)}`;
  }
  if (parts.length === 3) {
    return `${parts[0]}:${pad(parts[1])}:${pad(parts[2])}`;
  }
  return str;
}

/** 构造搜索关键词：用户手输剧名时自动补「解说」，避免搜出非解说正片/花絮 */
export function buildRecapSearchQuery(category: RecapCategoryId, userQuery: string): { keyword: string; tids: number } {
  const meta = RECAP_CATEGORIES.find((c) => c.id === category) ?? RECAP_CATEGORIES[0];
  const q = userQuery.trim();
  if (!q) {
    return { keyword: meta.keyword, tids: meta.tids };
  }
  const hasRecapWord = /解说|速看|一口气|全集/.test(q);
  return {
    keyword: hasRecapWord ? q : `${q} 一口气看完 解说`,
    tids: category === 'anime' ? 0 : 181,
  };
}

/** 白名单校验 B 站媒体流 CDN 域名，防止 SSRF */
export function isAllowedBiliStreamHost(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host.endsWith('.bilivideo.com') ||
      host.endsWith('.bilivideo.cn') ||
      host.endsWith('.hdslb.com') ||
      host.endsWith('.akamaized.net') ||
      host.endsWith('.biliapi.net')
    );
  } catch {
    return false;
  }
}

export async function getBiliAnonCookie(signal?: AbortSignal): Promise<string> {
  const cached = getCache<string>(BILI_COOKIE_CACHE_KEY);
  if (cached) return cached;
  try {
    const res = await fetchUpstream('https://api.bilibili.com/x/frontend/finger/spi', {
      timeoutMs: 4000,
      headers: { 'User-Agent': BILI_UA, Referer: 'https://www.bilibili.com/' },
      signal,
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: { b_3?: string; b_4?: string } };
      const b3 = json?.data?.b_3 || '';
      const b4 = json?.data?.b_4 || '';
      if (b3) {
        const cookie = b4 ? `buvid3=${b3}; buvid4=${b4}` : `buvid3=${b3}`;
        setCache(BILI_COOKIE_CACHE_KEY, cookie, BILI_COOKIE_TTL_MS);
        return cookie;
      }
    }
  } catch {
    /* 降级为无 cookie 请求 */
  }
  return '';
}

export function buildBiliStreamProxyUrl(bvid: string, cid: number | string): string {
  return `/api/recap/stream?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(String(cid))}`;
}

export async function searchBiliRecaps(opts: {
  category: RecapCategoryId;
  duration: RecapDurationFilter;
  order: RecapSortOrder;
  query: string;
  page: number;
  filterAdult: boolean;
  signal?: AbortSignal;
}): Promise<RecapListResponse> {
  const page = Math.max(1, Math.min(20, opts.page || 1));
  const { keyword, tids } = buildRecapSearchQuery(opts.category, opts.query);
  const cacheKey = `bili:recap:list:v1:${opts.category}:${opts.duration}:${opts.order}:${keyword}:${page}:${opts.filterAdult ? 1 : 0}`;
  const cached = getCache<RecapListResponse>(cacheKey);
  if (cached) return cached;

  const cookie = await getBiliAnonCookie(opts.signal);
  const params = new URLSearchParams({
    search_type: 'video',
    keyword,
    order: opts.order,
    duration: opts.duration,
    page: String(page),
    page_size: '24',
  });
  if (tids > 0) params.set('tids', String(tids));

  const url = `https://api.bilibili.com/x/web-interface/search/type?${params.toString()}`;
  const res = await fetchUpstream(url, {
    timeoutMs: 6500,
    headers: {
      'User-Agent': BILI_UA,
      Referer: 'https://search.bilibili.com/',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: opts.signal,
  });

  if (!res.ok) {
    throw new Error(`B站剧集速看接口 HTTP ${res.status}`);
  }

  const json = (await res.json()) as {
    code?: number;
    message?: string;
    data?: {
      numResults?: number;
      numPages?: number;
      result?: Array<{
        bvid?: string;
        title?: string;
        pic?: string;
        author?: string;
        duration?: string;
        play?: number;
        pubdate?: number;
        description?: string;
      }>;
    };
  };

  if (json.code !== 0) {
    throw new Error(json.message || `B站接口返回错误码 ${json.code}`);
  }

  const rawList = Array.isArray(json.data?.result) ? json.data.result : [];
  const seen = new Set<string>();
  const items: RecapVideoItem[] = [];

  for (const row of rawList) {
    const bvid = (row.bvid || '').trim();
    if (!bvid || !isValidBvid(bvid) || seen.has(bvid)) continue;
    seen.add(bvid);
    const title = cleanBiliTitle(row.title || '');
    if (!title) continue;
    const desc = cleanBiliTitle(row.description || '');
    if (opts.filterAdult && (isAdultContentItem({ title }) || isAdultContentItem({ title: desc }))) continue;
    const pubdate = typeof row.pubdate === 'number' && row.pubdate > 0 ? row.pubdate : 0;
    const year = pubdate > 0 ? String(new Date(pubdate * 1000).getFullYear()) : undefined;
    items.push({
      id: `bili:${bvid}`,
      bvid,
      title,
      cover: normalizeBiliCover(row.pic || ''),
      author: (row.author || '').trim() || 'UP主',
      duration: formatBiliDuration(row.duration),
      playCount: typeof row.play === 'number' && Number.isFinite(row.play) ? row.play : 0,
      pubdate,
      year,
      description: desc || undefined,
    });
  }

  const numPages = typeof json.data?.numPages === 'number' ? json.data.numPages : 1;
  const total = typeof json.data?.numResults === 'number' ? json.data.numResults : items.length;
  const result: RecapListResponse = {
    items,
    hasMore: page < Math.min(numPages, 20) && rawList.length > 0,
    total,
    page,
  };
  setCache(cacheKey, result, BILI_LIST_TTL_MS);
  return result;
}

interface BiliViewData {
  bvid?: string;
  cid?: number;
  title?: string;
  pic?: string;
  desc?: string;
  pubdate?: number;
  duration?: number;
  tname?: string;
  owner?: { name?: string };
  pages?: Array<{ cid?: number; page?: number; part?: string; duration?: number }>;
  ugc_season?: {
    title?: string;
    sections?: Array<{
      episodes?: Array<{
        bvid?: string;
        cid?: number;
        title?: string;
      }>;
    }>;
  };
}

export async function fetchBiliRecapDetail(
  bvid: string,
  signal?: AbortSignal
): Promise<VideoDetail & { episodeTitles?: string[] }> {
  const cleanId = bvid.trim();
  if (!isValidBvid(cleanId)) {
    throw new Error('无效的视频编号');
  }
  const cacheKey = `bili:recap:detail:v2:${cleanId}`;
  const cached = getCache<VideoDetail & { episodeTitles?: string[] }>(cacheKey);
  if (cached) return cached;

  const cookie = await getBiliAnonCookie(signal);
  const res = await fetchUpstream(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(cleanId)}`, {
    timeoutMs: 6000,
    headers: {
      'User-Agent': BILI_UA,
      Referer: 'https://www.bilibili.com/',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal,
  });

  if (!res.ok) {
    throw new Error(`获取剧集速看详情失败（HTTP ${res.status}）`);
  }
  const json = (await res.json()) as { code?: number; message?: string; data?: BiliViewData };
  if (json.code !== 0 || !json.data) {
    throw new Error(json.message || '未找到该剧集速看视频');
  }

  const d = json.data;
  const episodes: string[] = [];
  const episodeTitles: string[] = [];
  const pages = Array.isArray(d.pages) ? d.pages : [];

  if (pages.length > 1) {
    pages.forEach((p, idx) => {
      if (!p.cid) return;
      const label = cleanBiliTitle(p.part || '') || `第${p.page || idx + 1}集`;
      episodes.push(buildBiliStreamProxyUrl(cleanId, p.cid));
      episodeTitles.push(label);
    });
  } else {
    const seasonEps =
      d.ugc_season?.sections?.flatMap((sec) => (Array.isArray(sec.episodes) ? sec.episodes : [])) ?? [];
    if (seasonEps.length > 1 && seasonEps.some((ep) => ep.bvid === cleanId)) {
      seasonEps.slice(0, 100).forEach((ep, idx) => {
        if (!ep.bvid || !ep.cid || !isValidBvid(ep.bvid)) return;
        episodes.push(buildBiliStreamProxyUrl(ep.bvid, ep.cid));
        episodeTitles.push(cleanBiliTitle(ep.title || '') || `第${idx + 1}集`);
      });
    }
  }

  if (episodes.length === 0 && d.cid) {
    episodes.push(buildBiliStreamProxyUrl(cleanId, d.cid));
    episodeTitles.push(formatBiliDuration(d.duration) ? `全集速看 (${formatBiliDuration(d.duration)})` : '全集速看');
  }

  if (episodes.length === 0) {
    throw new Error('该视频暂无可播放分片');
  }

  const pubYear = d.pubdate ? String(new Date(d.pubdate * 1000).getFullYear()) : undefined;
  const detail: VideoDetail & { episodeTitles?: string[] } = {
    episodes,
    episodeTitles,
    videoInfo: {
      title: cleanBiliTitle(d.title || '') || cleanId,
      cover: normalizeBiliCover(d.pic || ''),
      desc: cleanBiliTitle(d.desc || '') || undefined,
      typeName: d.tname || '剧集速看',
      year: pubYear,
      director: d.owner?.name ? `UP主：${d.owner.name}` : undefined,
      remarks: formatBiliDuration(d.duration) || undefined,
      sourceKey: BILI_RECAP_SOURCE_KEY,
      sourceName: BILI_RECAP_SOURCE_NAME,
    },
  };

  setCache(cacheKey, detail, BILI_DETAIL_TTL_MS);
  return detail;
}

export async function resolveBiliMp4Url(
  bvid: string,
  cid: string,
  opts?: { signal?: AbortSignal; forceRefresh?: boolean }
): Promise<string> {
  const cleanId = bvid.trim();
  const cleanCid = cid.trim();
  if (!isValidBvid(cleanId) || !/^\d{1,20}$/.test(cleanCid)) {
    throw new Error('无效的播放参数');
  }
  const cacheKey = `bili:recap:mp4:v1:${cleanId}:${cleanCid}`;
  if (!opts?.forceRefresh) {
    const cached = getCache<string>(cacheKey);
    if (cached) return cached;
  }

  const cookie = await getBiliAnonCookie(opts?.signal);
  const playUrl =
    `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(cleanId)}` +
    `&cid=${encodeURIComponent(cleanCid)}&qn=80&fnval=1&platform=html5&high_quality=1`;

  const res = await fetchUpstream(playUrl, {
    timeoutMs: 6000,
    headers: {
      'User-Agent': BILI_UA,
      Referer: `https://www.bilibili.com/video/${cleanId}/`,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: opts?.signal,
  });

  if (!res.ok) {
    throw new Error(`解析播放地址失败（HTTP ${res.status}）`);
  }
  const json = (await res.json()) as {
    code?: number;
    message?: string;
    data?: {
      durl?: Array<{ url?: string; backup_url?: string[] }>;
    };
  };

  const primary = json.data?.durl?.[0]?.url || json.data?.durl?.[0]?.backup_url?.[0] || '';
  if (!primary || !isAllowedBiliStreamHost(primary)) {
    throw new Error(json.message || '未能获取到有效的 MP4 播放流');
  }

  const ssrf = await checkUpstreamAllowed(primary);
  if (!ssrf.ok) {
    throw new Error('媒体地址未通过安全校验');
  }

  setCache(cacheKey, primary, BILI_PLAYURL_TTL_MS);
  return primary;
}
