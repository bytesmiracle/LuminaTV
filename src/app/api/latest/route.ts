import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { cmsRequestHeaders, filterAdultResults, normalizeTitle } from '@/lib/cms-parser';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { isAdultSourceConfig } from '@/lib/adult-filter';
import type { SearchResultItem, SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

/** 单次拉取最多并发的主力源数量：兼顾覆盖面与首屏响应速度 */
const MAX_LATEST_SOURCES = 10;
/** 解说模式最多探测的源数量（控制冷启动探测耗时） */
const MAX_COMMENTARY_PROBE_SOURCES = 16;
const LATEST_CACHE_TTL = 3 * 60 * 1000;
const COMMENTARY_CLASS_CACHE_TTL = 60 * 60 * 1000;
const COMMENTARY_CLASS_RE = /影视解说|电影解说|剧集解说|短片解说|解说/;

export interface LatestVideoItem {
  id: string;
  sourceKey: string;
  vodId: string;
  title: string;
  cover: string;
  remarks?: string;
  typeName?: string;
  year?: string;
  area?: string;
  updatedAt: number;
  updatedText?: string;
  sourceName: string;
  sourceCount: number;
}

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
 * 动态探测采集站的「影视解说 / 电影解说」分类 ID（缓存 1 小时，零硬编码）。
 * 返回 null 表示该源不含解说分类。
 */
async function discoverCommentaryTypeId(
  source: SourceConfig,
  signal?: AbortSignal
): Promise<string | null> {
  if (!/^https?:\/\//.test(source.url || '')) return null;
  const base = source.url.replace(/\/+$/, '');
  const cacheKey = `commentary-tid:${base}`;
  const cached = getCache<{ tid: string | null }>(cacheKey);
  if (cached) return cached.tid;

  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) return null;

  try {
    const sep = base.includes('?') ? '&' : '?';
    const res = await fetchUpstream(`${base}${sep}ac=list`, {
      timeoutMs: 3500,
      headers: cmsRequestHeaders(),
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { class?: Array<{ type_id?: string | number; type_name?: string }> };
    const classes = Array.isArray(data?.class) ? data.class : [];
    // 优先匹配「影视解说」「电影解说」，排除「预告解说」作为次选
    const primary = classes.find(
      (c) => typeof c.type_name === 'string' && /影视解说|电影解说/.test(c.type_name)
    );
    const fallback = classes.find(
      (c) => typeof c.type_name === 'string' && COMMENTARY_CLASS_RE.test(c.type_name)
    );
    const matched = primary || fallback;
    const tid = matched?.type_id !== undefined ? String(matched.type_id) : null;
    setCache(cacheKey, { tid }, COMMENTARY_CLASS_CACHE_TTL);
    return tid;
  } catch {
    return null;
  }
}

async function fetchSourceLatest(
  source: SourceConfig,
  page: number,
  signal?: AbortSignal,
  typeId?: string
): Promise<Array<SearchResultItem & { updatedAt: number; updatedText?: string }>> {
  if (!/^https?:\/\//.test(source.url || '')) return [];
  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) return [];

  const base = source.url.replace(/\/+$/, '');
  const sep = base.includes('?') ? '&' : '?';
  const apiUrl = `${base}${sep}ac=videolist&pg=${page}${typeId ? `&t=${encodeURIComponent(typeId)}` : ''}`;
  try {
    const res = await fetchUpstream(apiUrl, {
      timeoutMs: 6000,
      headers: cmsRequestHeaders(),
      signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { list?: unknown };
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

/**
 * 采集站「最新入库」聚合接口：
 * 直接从已启用的主力采集站拉取 ac=videolist（原生按 vod_time 最新入库倒序），
 * 成人过滤 + 同名去重 + 按入库时间倒序，确保每部均为刚出片源、点开即可播。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: { sources?: SourceConfig[]; page?: number; filterAdult?: boolean; mode?: 'latest' | 'commentary' };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError('请求体格式错误', 400);
  }

  const mode = body.mode === 'commentary' ? 'commentary' : 'latest';
  const filterAdult = body.filterAdult !== false;
  const page = Math.min(20, Math.max(1, Math.floor(Number(body.page) || 1)));
  const rawSources = Array.isArray(body.sources) ? body.sources : [];
  const candidateSources = rawSources
    .filter((s) => s && typeof s.url === 'string' && (!filterAdult || !isAdultSourceConfig(s)));

  const activeSources =
    mode === 'commentary'
      ? candidateSources.slice(0, MAX_COMMENTARY_PROBE_SOURCES)
      : candidateSources.slice(0, MAX_LATEST_SOURCES);

  if (activeSources.length === 0) {
    return NextResponse.json({ items: [], hasMore: false });
  }

  const cacheKey = `${mode}:${page}:${filterAdult ? 1 : 0}:${activeSources.map((s) => s.key).join(',')}`;
  const cached = getCache<{ items: LatestVideoItem[]; hasMore: boolean }>(cacheKey);
  if (cached) return NextResponse.json(cached);

  let batches: Array<Array<SearchResultItem & { updatedAt: number; updatedText?: string }>>;
  if (mode === 'commentary') {
    const discovered = await Promise.all(
      activeSources.map(async (s) => ({
        source: s,
        tid: await discoverCommentaryTypeId(s, req.signal),
      }))
    );
    const withCommentary = discovered
      .filter((d): d is { source: SourceConfig; tid: string } => Boolean(d.tid))
      .slice(0, MAX_LATEST_SOURCES);

    if (withCommentary.length === 0) {
      return NextResponse.json({ items: [], hasMore: false });
    }
    batches = await Promise.all(
      withCommentary.map(({ source, tid }) => fetchSourceLatest(source, page, req.signal, tid))
    );
  } else {
    batches = await Promise.all(
      activeSources.map((s) => fetchSourceLatest(s, page, req.signal))
    );
  }
  const all = batches.flat().filter((item) => item.name);
  const filtered = filterAdultResults(all, filterAdult);

  // 同名聚合去重：保留最新更新时间条目，并统计可播源数
  const byTitle = new Map<string, LatestVideoItem>();
  for (const item of filtered) {
    const key = normalizeTitle(item.name) || item.name;
    const prev = byTitle.get(key);
    if (!prev) {
      byTitle.set(key, {
        id: `${item.sourceKey}_${item.vodId}`,
        sourceKey: item.sourceKey,
        vodId: item.vodId,
        title: item.name,
        cover: item.pic || '',
        remarks: item.remarks,
        typeName: item.typeName,
        year: item.year,
        area: item.area,
        updatedAt: item.updatedAt,
        updatedText: item.updatedText,
        sourceName: item.sourceName,
        sourceCount: 1,
      });
    } else {
      prev.sourceCount += 1;
      if (item.updatedAt > prev.updatedAt) {
        prev.sourceKey = item.sourceKey;
        prev.vodId = item.vodId;
        prev.updatedAt = item.updatedAt;
        prev.updatedText = item.updatedText;
        if (item.remarks) prev.remarks = item.remarks;
        if (item.pic) prev.cover = item.pic;
      } else if (!prev.cover && item.pic) {
        prev.cover = item.pic;
      }
    }
  }

  const items = Array.from(byTitle.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  const result = { items, hasMore: items.length >= 15 && page < 20 };
  if (items.length > 0) {
    setCache(cacheKey, result, LATEST_CACHE_TTL);
  }

  return NextResponse.json(result);
}
