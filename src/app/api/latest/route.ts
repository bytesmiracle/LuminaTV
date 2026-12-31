import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { cmsRequestHeaders, parseCmsJson } from '@/lib/cms-parser';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { isAdultSourceConfig } from '@/lib/adult-filter';
import {
  aggregateLatestBatches,
  matchesSportsSubFilter,
  pickSportsCategoryIds,
  raceFastBatches,
  type CmsCategoryNode,
  type LatestAggregateResult,
  type LatestRawItem,
  type LatestVideoItem,
  type SportsSubFilter,
} from '@/lib/latest-aggregate';
import type { SourceConfig } from '@/lib/types';

export type { LatestVideoItem };

export const runtime = 'nodejs';

/** 单次拉取最多并发的主力源数量：兼顾覆盖面与首屏响应速度 */
const MAX_LATEST_SOURCES = 8;
/** 解说模式最多探测的源数量 */
const MAX_COMMENTARY_PROBE_SOURCES = 12;
/** 体育赛事模式最多探测的源数量（包含体育分类的采集站分布更分散） */
const MAX_SPORTS_PROBE_SOURCES = 24;
const DISCOVER_TIMEOUT_MS = 2600;
const FETCH_TIMEOUT_MS = 3800;
const LATEST_FRESH_TTL = 3 * 60 * 1000;
const LATEST_STALE_TTL = 2 * 60 * 60 * 1000;
const COMMENTARY_CLASS_CACHE_TTL = 60 * 60 * 1000;
const COMMENTARY_FAIL_CACHE_TTL = 5 * 60 * 1000;
const COMMENTARY_CLASS_RE = /影视解说|电影解说|剧集解说|短片解说|解说/;

type LatestMode = 'latest' | 'commentary' | 'sports';

const VALID_SPORTS_FILTERS = new Set<SportsSubFilter>([
  'all',
  'basketball',
  'nba',
  'cba',
  'football',
  'youth',
  'other',
]);

function normalizeSportsFilter(raw: unknown): SportsSubFilter {
  return typeof raw === 'string' && VALID_SPORTS_FILTERS.has(raw as SportsSubFilter)
    ? (raw as SportsSubFilter)
    : 'all';
}

function sportsSearchKeyword(subFilter: SportsSubFilter): string | undefined {
  if (subFilter === 'nba') return 'NBA';
  if (subFilter === 'cba') return 'CBA';
  if (subFilter === 'youth') return '青少年';
  return undefined;
}

interface LatestSWRRecord {
  result: LatestAggregateResult;
  freshUntil: number;
}

const inFlightSWR = new Map<string, Promise<void>>();

function parseVodTime(raw: unknown): { ts: number; text?: string } {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return { ts: ms };
  }
  if (typeof raw === 'string' && raw.trim()) {
    const text = raw.trim();
    // 兼容 "2026-12-04 21:30:00"
    const parsed = Date.parse(text.replace(' ', 'T'));
    return { ts: Number.isFinite(parsed) ? parsed : 0, text };
  }
  return { ts: 0 };
}

/**
 * 动态探测采集站的特定聚合分类 ID 列表（解说返回单个；体育返回全部子分类 ID 列表以防父分类漏掉篮球/足球赛事）。
 * 成功缓存 1 小时，失败负缓存 5 分钟。
 */
async function discoverSpecialTypeIds(
  source: SourceConfig,
  mode: 'commentary' | 'sports',
  signal?: AbortSignal,
  sportsFilter: SportsSubFilter = 'all'
): Promise<string[]> {
  if (!/^https?:\/\//.test(source.url || '')) return [];
  const base = source.url.replace(/\/+$/, '');
  const cacheKey = mode === 'sports' ? `sports-tids-v3:${sportsFilter}:${base}` : `${mode}-tids-v2:${base}`;
  const cached = getCache<{ tids: string[] }>(cacheKey);
  if (cached) return cached.tids;

  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) {
    setCache(cacheKey, { tids: [] }, COMMENTARY_FAIL_CACHE_TTL);
    return [];
  }

  try {
    const sep = base.includes('?') ? '&' : '?';
    const res = await fetchUpstream(`${base}${sep}ac=list`, {
      timeoutMs: DISCOVER_TIMEOUT_MS,
      headers: cmsRequestHeaders(),
      signal,
    });
    if (!res.ok) {
      setCache(cacheKey, { tids: [] }, COMMENTARY_FAIL_CACHE_TTL);
      return [];
    }
    const data = (await res.json()) as { class?: CmsCategoryNode[] };
    const classes = Array.isArray(data?.class) ? data.class : [];

    let tids: string[];
    if (mode === 'sports') {
      const maxIds = sportsFilter === 'all' ? 4 : 2;
      tids = pickSportsCategoryIds(classes, maxIds, sportsFilter);
    } else {
      const primary = classes.find((c) => typeof c.type_name === 'string' && /影视解说|电影解说/.test(c.type_name));
      const fallback = classes.find((c) => typeof c.type_name === 'string' && COMMENTARY_CLASS_RE.test(c.type_name));
      const matched = primary || fallback;
      tids = matched?.type_id !== undefined ? [String(matched.type_id)] : [];
    }
    setCache(cacheKey, { tids }, COMMENTARY_CLASS_CACHE_TTL);
    return tids;
  } catch {
    setCache(cacheKey, { tids: [] }, COMMENTARY_FAIL_CACHE_TTL);
    return [];
  }
}

async function fetchSourceLatest(
  source: SourceConfig,
  page: number,
  signal?: AbortSignal,
  typeId?: string,
  keyword?: string
): Promise<LatestRawItem[]> {
  if (!/^https?:\/\//.test(source.url || '')) return [];
  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) return [];

  const base = source.url.replace(/\/+$/, '');
  const sep = base.includes('?') ? '&' : '?';
  const apiUrl = `${base}${sep}ac=videolist&pg=${page}${typeId ? `&t=${encodeURIComponent(typeId)}` : ''}${
    keyword ? `&wd=${encodeURIComponent(keyword)}` : ''
  }`;
  try {
    const res = await fetchUpstream(apiUrl, {
      timeoutMs: FETCH_TIMEOUT_MS,
      headers: cmsRequestHeaders(),
      signal,
    });
    if (!res.ok) return [];
    const data = parseCmsJson(await res.text()) as { list?: unknown };
    if (!Array.isArray(data?.list)) return [];
    return data.list.map((raw) => {
      const vod = raw as Record<string, unknown>;
      const { ts, text } = parseVodTime(vod.vod_time ?? vod.vod_time_add);
      return {
        sourceKey: source.key,
        sourceName: source.name,
        vodId: String(vod.vod_id ?? ''),
        name: String(vod.vod_name ?? '').trim(),
        pic: typeof vod.vod_pic === 'string' ? vod.vod_pic : undefined,
        typeName: typeof vod.type_name === 'string' ? vod.type_name : undefined,
        year: typeof vod.vod_year === 'string' ? vod.vod_year : undefined,
        area: typeof vod.vod_area === 'string' ? vod.vod_area : undefined,
        remarks: typeof vod.vod_remarks === 'string' ? vod.vod_remarks : undefined,
        sourceUrl: source.url,
        isAdult: source.isAdult,
        updatedAt: ts,
        updatedText: text,
      };
    });
  } catch {
    return [];
  }
}

function storeLatestCache(cacheKey: string, result: LatestAggregateResult): void {
  if (result.items.length === 0) return;
  const record: LatestSWRRecord = {
    result,
    freshUntil: Date.now() + LATEST_FRESH_TTL,
  };
  setCache(cacheKey, record, LATEST_STALE_TTL);
}

function finalizeLatestAggregate(
  batches: LatestRawItem[][],
  mode: LatestMode,
  sportsFilter: SportsSubFilter,
  filterAdult: boolean,
  page: number
): LatestAggregateResult {
  const agg = aggregateLatestBatches(batches, filterAdult, page);
  if (mode !== 'sports' || sportsFilter === 'all') {
    return agg;
  }
  const items = agg.items.filter((item) => matchesSportsSubFilter(item, sportsFilter));
  return { items, hasMore: items.length >= 10 && page < 20 };
}

async function computeLatestWithFastDeadline(
  cacheKey: string,
  activeSources: SourceConfig[],
  mode: LatestMode,
  sportsFilter: SportsSubFilter,
  filterAdult: boolean,
  page: number,
  clientSignal?: AbortSignal
): Promise<LatestAggregateResult> {
  const upstreamCtrl = new AbortController();
  const capTimer = setTimeout(() => upstreamCtrl.abort(), 7500);
  const onClientAbort = () => upstreamCtrl.abort();
  clientSignal?.addEventListener('abort', onClientAbort, { once: true });

  const isSpecial = mode === 'commentary' || mode === 'sports';
  const keyword = mode === 'sports' ? sportsSearchKeyword(sportsFilter) : undefined;
  const tasks: Array<() => Promise<LatestRawItem[]>> = isSpecial
    ? activeSources.map((source) => async () => {
        // 流水线执行：每个源探到目标分类 ID（体育按小类精确分发，必要时联动 wd=NBA/CBA/青少年）后立即并发拉取片单
        const tids = await discoverSpecialTypeIds(source, mode, upstreamCtrl.signal, sportsFilter);
        if (tids.length === 0) return [];
        if (tids.length === 1) {
          return fetchSourceLatest(source, page, upstreamCtrl.signal, tids[0], keyword);
        }
        const subBatches = await Promise.all(
          tids.map((tid) => fetchSourceLatest(source, page, upstreamCtrl.signal, tid, keyword))
        );
        return subBatches.flat();
      })
    : activeSources.map((source) => () => fetchSourceLatest(source, page, upstreamCtrl.signal));

  const fastBatches = await raceFastBatches(tasks, {
    minReady: isSpecial ? 2 : 3,
    softDeadlineMs: isSpecial ? 1800 : 1500,
    hardDeadlineMs: isSpecial ? 4200 : 3600,
    onAllSettled: (fullBatches) => {
      clearTimeout(capTimer);
      const fullResult = finalizeLatestAggregate(fullBatches, mode, sportsFilter, filterAdult, page);
      storeLatestCache(cacheKey, fullResult);
    },
  });

  // 先行返回首批聚合结果，放开 clientSignal 中断绑定让未完的慢源在后台继续更新缓存
  clientSignal?.removeEventListener('abort', onClientAbort);

  const initialResult = finalizeLatestAggregate(fastBatches, mode, sportsFilter, filterAdult, page);
  storeLatestCache(cacheKey, initialResult);
  return initialResult;
}

/**
 * 采集站「最新入库 / 影视解说 / 体育赛事」聚合接口：
 * - 支持服务端 Stale-While-Revalidate：过期缓存 0ms 秒回，同时后台去重静默刷新；
 * - 解说与体育模式按单源流水线探测并按指定小类精准直拉，配合竞速软截止避免单源拖死整页。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: {
    sources?: SourceConfig[];
    page?: number;
    filterAdult?: boolean;
    mode?: LatestMode;
    sportsFilter?: SportsSubFilter;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError('请求体格式错误', 400);
  }

  const mode: LatestMode = body.mode === 'commentary' ? 'commentary' : body.mode === 'sports' ? 'sports' : 'latest';
  const sportsFilter: SportsSubFilter = mode === 'sports' ? normalizeSportsFilter(body.sportsFilter) : 'all';
  const filterAdult = body.filterAdult !== false;
  const page = Math.min(20, Math.max(1, Math.floor(Number(body.page) || 1)));
  const rawSources = Array.isArray(body.sources) ? body.sources : [];
  const candidateSources = rawSources
    .filter((s) => s && typeof s.url === 'string' && (!filterAdult || !isAdultSourceConfig(s)));

  const activeSources =
    mode === 'latest'
      ? candidateSources.slice(0, MAX_LATEST_SOURCES)
      : mode === 'sports'
        ? candidateSources.slice(0, MAX_SPORTS_PROBE_SOURCES)
        : candidateSources.slice(0, MAX_COMMENTARY_PROBE_SOURCES);

  if (activeSources.length === 0) {
    return NextResponse.json({ items: [], hasMore: false });
  }

  const cacheKey = `v4:${mode}:${sportsFilter}:${page}:${filterAdult ? 1 : 0}:${activeSources.map((s) => s.key).join(',')}`;
  const cached = getCache<LatestSWRRecord>(cacheKey);
  if (cached) {
    if (Date.now() > cached.freshUntil && !inFlightSWR.has(cacheKey)) {
      const refreshJob = computeLatestWithFastDeadline(cacheKey, activeSources, mode, sportsFilter, filterAdult, page)
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => {
          inFlightSWR.delete(cacheKey);
        });
      inFlightSWR.set(cacheKey, refreshJob);
    }
    return NextResponse.json(cached.result);
  }

  const result = await computeLatestWithFastDeadline(
    cacheKey,
    activeSources,
    mode,
    sportsFilter,
    filterAdult,
    page,
    req.signal
  );
  return NextResponse.json(result);
}
