import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { cmsRequestHeaders, filterAdultResults, normalizeTitle } from '@/lib/cms-parser';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SearchResultItem, SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

/** 单次拉取最多并发的主力源数量：兼顾覆盖面与首屏响应速度 */
const MAX_LATEST_SOURCES = 6;
const LATEST_CACHE_TTL = 3 * 60 * 1000;

export interface LatestVideoItem {
  id: string;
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

async function fetchSourceLatest(
  source: SourceConfig,
  page: number,
  signal?: AbortSignal
): Promise<Array<SearchResultItem & { updatedAt: number; updatedText?: string }>> {
  if (!/^https?:\/\//.test(source.url || '')) return [];
  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) return [];

  const base = source.url.replace(/\/+$/, '');
  const apiUrl = `${base}?ac=videolist&pg=${page}`;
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

  let body: { sources?: SourceConfig[]; page?: number; filterAdult?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return jsonError('请求体格式错误', 400);
  }

  const filterAdult = body.filterAdult !== false;
  const page = Math.min(20, Math.max(1, Math.floor(Number(body.page) || 1)));
  const rawSources = Array.isArray(body.sources) ? body.sources : [];
  const activeSources = rawSources
    .filter((s) => s && typeof s.url === 'string' && (!filterAdult || !s.isAdult))
    .slice(0, MAX_LATEST_SOURCES);

  if (activeSources.length === 0) {
    return NextResponse.json({ items: [], hasMore: false });
  }

  const cacheKey = `latest:${page}:${filterAdult ? 1 : 0}:${activeSources.map((s) => s.key).join(',')}`;
  const cached = getCache<{ items: LatestVideoItem[]; hasMore: boolean }>(cacheKey);
  if (cached) return NextResponse.json(cached);

  const batches = await Promise.all(
    activeSources.map((s) => fetchSourceLatest(s, page, req.signal))
  );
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
  setCache(cacheKey, result, LATEST_CACHE_TTL);

  return NextResponse.json(result);
}
