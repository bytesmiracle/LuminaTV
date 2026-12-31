import { api } from './client-api';
import { db, type MediaCacheEntry } from './db';
import { parseM3u8Playlist } from './m3u8-parse';
import { isAdultSourceConfig } from './adult-filter';
import { sortFastVodSources, type LatestAggregateResult, type SportsSubFilter } from './latest-aggregate';
import { LIVE_PROBE_TTL_MS, isInDisabledSubscription, isSourceDisabled, resolveSource, useAppStore } from './store';
import type { MusicMvItem, ShortFeedItem, SourceConfig, SourceSearchOutcome } from './types';
import type { MusicTrack } from './music-providers';
import {
  buildSegmentCacheKey,
  enforceQuota,
  ensurePersistentStorage,
  hasCachedSegment,
  loadCacheSettings,
  putCachedSegmentResilient,
  type CacheEvictionPolicy,
  type CacheSettings,
} from './video-cache';
import { shouldPrefetch } from './video-prefetcher';

const SMART_CACHE_CHANGED_EVENT = 'luminatv:smart-cache-changed';
const TOUCH_DEBOUNCE_MS = 25_000;
/**
 * 缓存总量的上界估计：写入只做累加（覆盖同名条目会高估），估计值超限或太久没核对
 * 才整表扫描，避免每次写入都把所有条目读进内存。
 */
const QUOTA_RESCAN_MS = 10 * 60 * 1000;
let quotaEstimate: { bytes: number; scannedAt: number } | null = null;
const touchCacheTimers = new Map<string, number>();

export interface SmartCacheHit<T> {
  data: T;
  stale: boolean;
  createdAt: number;
  lastAccess: number;
  hitCount: number;
}

export interface SmartCacheSummary {
  entries: number;
  bytes: number;
  expiredEntries: number;
  shortsFeeds: number;
  vodDetails: number;
}

export function onSmartCacheChanged(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(SMART_CACHE_CHANGED_EVENT, listener);
  return () => window.removeEventListener(SMART_CACHE_CHANGED_EVENT, listener);
}

function notifySmartCacheChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SMART_CACHE_CHANGED_EVENT));
  }
}

export function canIdlePreCacheNow(): boolean {
  const settings = loadCacheSettings();
  if (!settings.enabled || !settings.idlePreCacheEnabled) return false;
  if (!shouldPrefetch()) return false;
  const conn = (navigator as { connection?: { type?: string } }).connection;
  if (conn?.type === 'cellular' && !settings.idlePreCacheOnCellular) {
    return false;
  }
  return true;
}

/** 根据源集合生成稳定短签名，确保切源后缓存自动隔离 */
export function buildShortsSourceSignature(sources: Pick<SourceConfig, 'key' | 'url'>[]): string {
  return sources
    .slice(0, 32)
    .map((s) => s.key)
    .sort()
    .join(',');
}

export function buildShortsFeedCacheKey(
  category: string,
  page: number,
  sourceSig: string,
  customFeedUrl = ''
): string {
  return `shorts:feed:v3:${category}:p${page}:${sourceSig}:${customFeedUrl ? customFeedUrl.slice(-24) : 'std'}`;
}

export function buildVodDetailCacheKey(sourceKey: string, vodId: string): string {
  return `vod:detail:${sourceKey}_${vodId}`;
}

export function buildMusicChartCacheKey(type: string, hasLx = false): string {
  return `music:chart:${type}:${hasLx ? 'lx' : 'std'}`;
}

export function buildMusicMvCacheKey(mode: string, area: string): string {
  return `music:mv:${mode}:${area}`;
}

export type PortalLatestFeedMode = 'latest' | 'commentary' | 'sports';

export function buildPortalLatestSnapshotKey(
  mode: PortalLatestFeedMode,
  filterAdult: boolean,
  sportsFilter: SportsSubFilter = 'all'
): string {
  return mode === 'sports'
    ? `portal:feed:v3:sports:${sportsFilter}:${filterAdult ? 'safe' : 'all'}`
    : `portal:feed:v1:${mode}:${filterAdult ? 'safe' : 'all'}`;
}

export interface PortalLatestSnapshot {
  items: LatestAggregateResult['items'];
  hasMore: boolean;
  sourceKeySig: string;
  savedAt: number;
}

const PORTAL_SNAPSHOT_FRESH_MS = 3 * 60 * 1000;
const PORTAL_SNAPSHOT_DISK_TTL_MS = 24 * 60 * 60 * 1000;

/** 从当前启用的点播源中筛出非成人/未禁用源，并按健康测速延迟优先排序 */
export function selectFastActiveVodSources(): SourceConfig[] {
  const store = useAppStore.getState();
  const seen = new Set<string>();
  const eligible = store.selectedKeys
    .filter(
      (key) =>
        !isSourceDisabled(store, key) &&
        !isInDisabledSubscription(store, key)
    )
    .map((key) => resolveSource(store, key))
    .filter((s): s is SourceConfig => {
      if (!s || seen.has(s.key)) return false;
      if (store.yellowFilter && (s.isAdult || isAdultSourceConfig(s))) return false;
      if (!store.adultSourcesEnabled && isAdultSourceConfig(s)) return false;
      seen.add(s.key);
      return true;
    });
  return sortFastVodSources(eligible, store.sourceHealth);
}

/** 读取本地固化的最新入库 / 影视解说 / 体育赛事首屏快照，用于页面刷新后 0ms 立即展示 */
export async function getPortalLatestSnapshot(
  mode: PortalLatestFeedMode,
  filterAdult: boolean,
  sportsFilter: SportsSubFilter = 'all'
): Promise<(PortalLatestSnapshot & { needsBackgroundRefresh: boolean }) | null> {
  const hit = await getSmartCache<PortalLatestSnapshot>(buildPortalLatestSnapshotKey(mode, filterAdult, sportsFilter));
  if (!hit?.data?.items?.length) return null;
  const age = Date.now() - (hit.data.savedAt || hit.createdAt || 0);
  return {
    ...hit.data,
    needsBackgroundRefresh: hit.stale || age > PORTAL_SNAPSHOT_FRESH_MS,
  };
}

/** 将最新入库 / 影视解说 / 体育赛事首屏聚合结果持久化到本地 IndexedDB */
export async function setPortalLatestSnapshot(
  mode: PortalLatestFeedMode,
  filterAdult: boolean,
  data: LatestAggregateResult,
  sourceKeySig = '',
  sportsFilter: SportsSubFilter = 'all'
): Promise<void> {
  if (!data.items?.length) return;
  const settings = loadCacheSettings();
  await setSmartCache(
    buildPortalLatestSnapshotKey(mode, filterAdult, sportsFilter),
    {
      items: data.items.slice(0, 60),
      hasMore: data.hasMore,
      sourceKeySig,
      savedAt: Date.now(),
    } satisfies PortalLatestSnapshot,
    {
      kind: 'portal-feed',
      category: `portal-${mode}`,
      priority: 8,
      ttlMs: Math.max(settings.metadataTtlMs, PORTAL_SNAPSHOT_DISK_TTL_MS),
    }
  );
}

/** 闲置后台静默保鲜首页「最新入库」与「影视解说」 */
export async function prewarmPortalLatestFeeds(opts?: { signal?: AbortSignal; force?: boolean }): Promise<number> {
  const settings = loadCacheSettings();
  if (!settings.enabled) return 0;
  const store = useAppStore.getState();
  const sources = selectFastActiveVodSources();
  if (sources.length === 0) return 0;

  let updated = 0;
  for (const mode of ['latest', 'commentary', 'sports'] as const) {
    if (opts?.signal?.aborted) break;
    const snap = await getPortalLatestSnapshot(mode, store.yellowFilter);
    if (!opts?.force && snap && !snap.needsBackgroundRefresh) continue;
    try {
      const slice = mode === 'latest' ? sources.slice(0, 8) : sources.slice(0, 12);
      const res = await api.latest(slice, 1, store.yellowFilter, opts?.signal, mode);
      if (res.items.length > 0) {
        const sig = slice.map((s) => s.key).join(',');
        await setPortalLatestSnapshot(mode, store.yellowFilter, res, sig);
        updated += res.items.length;
      }
    } catch {
      /* 空闲保鲜失败静默跳过 */
    }
  }
  return updated;
}

/**
 * 读取本地预缓存（Stale-While-Revalidate）：
 * 即使已过期仍返回 stale: true 的旧数据用于首屏 0ms 秒开，由调用方决定是否静默回源刷新。
 */
export async function getSmartCache<T>(key: string): Promise<SmartCacheHit<T> | null> {
  try {
    const entry = await db.mediaCache.get(key);
    if (!entry) return null;
    const data = JSON.parse(entry.payload) as T;
    const now = Date.now();
    const lastTouch = touchCacheTimers.get(key) ?? 0;
    if (now - lastTouch > TOUCH_DEBOUNCE_MS) {
      touchCacheTimers.set(key, now);
      void db.mediaCache.update(key, { lastAccess: now, hitCount: entry.hitCount + 1 }).catch(() => {});
    }
    return {
      data,
      stale: now > entry.expiresAt,
      createdAt: entry.createdAt,
      lastAccess: entry.lastAccess,
      hitCount: entry.hitCount,
    };
  } catch {
    return null;
  }
}

export async function setSmartCache(
  key: string,
  data: unknown,
  opts: {
    kind: MediaCacheEntry['kind'];
    category: string;
    priority?: number;
    ttlMs?: number;
  }
): Promise<void> {
  try {
    const settings = loadCacheSettings();
    const payload = JSON.stringify(data);
    const bytes = payload.length * 2;
    const now = Date.now();
    const ttl = opts.ttlMs ?? settings.metadataTtlMs;
    await db.mediaCache.put({
      key,
      kind: opts.kind,
      category: opts.category,
      priority: opts.priority ?? 5,
      payload,
      bytes,
      createdAt: now,
      lastAccess: now,
      hitCount: 1,
      expiresAt: now + ttl,
    });
    if (quotaEstimate) quotaEstimate.bytes += bytes;
    if (
      !quotaEstimate ||
      quotaEstimate.bytes > settings.metadataMaxBytes ||
      now - quotaEstimate.scannedAt > QUOTA_RESCAN_MS
    ) {
      await enforceSmartCacheQuota(settings);
    }
    notifySmartCacheChanged();
  } catch {
    /* IndexedDB 不可用时静默降级 */
  }
}

function compareMediaEntries(
  a: MediaCacheEntry,
  b: MediaCacheEntry,
  policy: CacheEvictionPolicy,
  pinnedKeys: Set<string>
): number {
  if (policy === 'fifo') {
    return a.createdAt - b.createdAt;
  }
  if (policy === 'lfu') {
    const diff = a.hitCount - b.hitCount;
    return diff !== 0 ? diff : a.lastAccess - b.lastAccess;
  }
  if (policy === 'pin-recent') {
    const aPin = a.priority >= 8 || pinnedKeys.has(a.key) ? 1 : 0;
    const bPin = b.priority >= 8 || pinnedKeys.has(b.key) ? 1 : 0;
    if (aPin !== bPin) return aPin - bPin;
  }
  return a.lastAccess - b.lastAccess;
}

/** 淘汰过期与超配额的元数据预缓存 */
export async function enforceSmartCacheQuota(
  settings?: CacheSettings,
  opts?: { purgeExpiredOnly?: boolean }
): Promise<number> {
  const conf = settings ?? loadCacheSettings();
  try {
    const now = Date.now();
    const all = await db.mediaCache.toArray();
    let removed = 0;
    const toDelete: string[] = [];
    const alive: MediaCacheEntry[] = [];

    for (const item of all) {
      if (now > item.expiresAt) {
        toDelete.push(item.key);
      } else {
        alive.push(item);
      }
    }

    if (toDelete.length > 0) {
      await db.mediaCache.bulkDelete(toDelete);
      removed += toDelete.length;
    }

    if (opts?.purgeExpiredOnly) {
      if (removed > 0) notifySmartCacheChanged();
      return removed;
    }

    let totalBytes = alive.reduce((sum, item) => sum + item.bytes, 0);
    quotaEstimate = { bytes: totalBytes, scannedAt: now };
    if (totalBytes <= conf.metadataMaxBytes) {
      if (removed > 0) notifySmartCacheChanged();
      return removed;
    }

    const pinnedKeys = new Set<string>();
    if (conf.evictionPolicy === 'pin-recent') {
      try {
        const recentHistory = await db.history.orderBy('timestamp').reverse().limit(30).toArray();
        for (const h of recentHistory) {
          pinnedKeys.add(buildVodDetailCacheKey(h.sourceKey, h.vodId));
        }
      } catch { /* 忽略 */ }
    }

    const sorted = [...alive].sort((a, b) => compareMediaEntries(a, b, conf.evictionPolicy, pinnedKeys));
    const overDelete: string[] = [];
    for (const item of sorted) {
      if (totalBytes <= conf.metadataMaxBytes) break;
      totalBytes -= item.bytes;
      overDelete.push(item.key);
    }
    quotaEstimate = { bytes: totalBytes, scannedAt: now };

    if (overDelete.length > 0) {
      await db.mediaCache.bulkDelete(overDelete);
      removed += overDelete.length;
    }

    if (removed > 0) notifySmartCacheChanged();
    return removed;
  } catch {
    return 0;
  }
}

export async function getSmartCacheSummary(): Promise<SmartCacheSummary> {
  try {
    const now = Date.now();
    const all = await db.mediaCache.toArray();
    let bytes = 0;
    let expiredEntries = 0;
    let shortsFeeds = 0;
    let vodDetails = 0;
    for (const item of all) {
      bytes += item.bytes;
      if (now > item.expiresAt) expiredEntries += 1;
      if (item.kind === 'shorts-feed') shortsFeeds += 1;
      else if (item.kind === 'vod-detail') vodDetails += 1;
    }
    return { entries: all.length, bytes, expiredEntries, shortsFeeds, vodDetails };
  } catch {
    return { entries: 0, bytes: 0, expiredEntries: 0, shortsFeeds: 0, vodDetails: 0 };
  }
}

export async function clearExpiredAllCaches(): Promise<{ smartRemoved: number; segmentRemoved: number }> {
  const settings = loadCacheSettings();
  const [smartRemoved, segmentRemoved] = await Promise.all([
    enforceSmartCacheQuota(settings, { purgeExpiredOnly: true }),
    enforceQuota(settings),
  ]);
  notifySmartCacheChanged();
  return { smartRemoved, segmentRemoved };
}

export async function clearAllSmartCache(): Promise<void> {
  try {
    await db.mediaCache.clear();
    quotaEstimate = null;
    notifySmartCacheChanged();
  } catch { /* 忽略 */ }
}

async function warmM3u8Segments(
  rawUrl: string,
  episodeKey: string,
  priority: number,
  maxSegments: number,
  proxyPlayback: boolean,
  settings: CacheSettings,
  signal?: AbortSignal
): Promise<boolean> {
  if (!rawUrl || !/\.m3u8(\?|$)/i.test(rawUrl)) return false;
  const proxyOf = (u: string) => `/api/proxy?url=${encodeURIComponent(u)}`;
  const targetUrl = proxyPlayback && !rawUrl.startsWith('/api/') ? proxyOf(rawUrl) : rawUrl;

  const tryOne = async (urlToParse: string): Promise<boolean> => {
    try {
      const playlist = await parseM3u8Playlist(urlToParse);
      if (playlist.byterange || playlist.segments.length === 0) return false;
      const head = playlist.segments.slice(0, maxSegments);
      let cachedAny = false;
      for (let i = 0; i < head.length; i++) {
        if (signal?.aborted) break;
        const seg = head[i];
        const key = buildSegmentCacheKey(seg.url);
        if (await hasCachedSegment(key)) {
          cachedAny = true;
          continue;
        }
        const started = performance.now();
        const res = await fetch(seg.url, { signal, headers: { Accept: '*/*' } });
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        const putRes = await putCachedSegmentResilient(key, buf, {
          episodeKey,
          index: i + 1,
          costMs: performance.now() - started,
          settings,
          priority,
        });
        if (putRes === 'ok') cachedAny = true;
        else if (putRes === 'quota') break;
      }
      return cachedAny;
    } catch {
      return false;
    }
  };

  const ok = await tryOne(targetUrl);
  if (!ok && !targetUrl.startsWith('/api/') && !signal?.aborted) {
    return tryOne(proxyOf(rawUrl));
  }
  return ok;
}

/** 选出当前启用且健康的短剧候选源（与 /shorts 页面保持一致） */
export function getActiveShortCandidateSources(): SourceConfig[] {
  const store = useAppStore.getState();
  const seen = new Set<string>();
  return store.selectedKeys
    .map((k) => resolveSource(store, k))
    .filter((s): s is SourceConfig => {
      if (!s || seen.has(s.key) || isAdultSourceConfig(s)) return false;
      seen.add(s.key);
      return true;
    })
    .sort((a, b) => {
      const ha = store.sourceHealth[a.key];
      const hb = store.sourceHealth[b.key];
      const sa = ha?.ok ? ha.ms || 1000 : ha ? 90_000 : 10_000;
      const sb = hb?.ok ? hb.ms || 1000 : hb ? 90_000 : 10_000;
      return sa - sb;
    })
    .slice(0, 32);
}

/**
 * 预热单个短剧分类列表 + 头部高概率点击短剧首段：
 * 供 IdlePrefetcher 与设置中心「立即预热」复用。
 */
export async function prewarmShortsCategory(
  category: string,
  opts?: { signal?: AbortSignal; forceRefresh?: boolean }
): Promise<number> {
  const settings = loadCacheSettings();
  if (!settings.enabled) return 0;

  const sources = getActiveShortCandidateSources();
  if (sources.length === 0) return 0;

  let customFeedUrl = '';
  try {
    customFeedUrl = localStorage.getItem('lumina-shorts-custom-feed') || '';
  } catch { /* 忽略 */ }

  const sig = buildShortsSourceSignature(sources);
  const cacheKey = buildShortsFeedCacheKey(category, 1, sig, customFeedUrl);
  let items: ShortFeedItem[] = [];

  const existing = !opts?.forceRefresh ? await getSmartCache<{ list: ShortFeedItem[]; hasMore: boolean }>(cacheKey) : null;
  if (existing && !existing.stale && existing.data?.list?.length > 0) {
    items = existing.data.list;
  } else {
    try {
      const res = await fetch('/api/shorts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sources,
          category,
          page: 1,
          allowAdult: false,
          customFeedUrl,
        }),
        signal: opts?.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as { list?: ShortFeedItem[]; hasMore?: boolean };
        items = data.list ?? [];
        if (items.length > 0) {
          await setSmartCache(
            cacheKey,
            { list: items, hasMore: Boolean(data.hasMore) },
            { kind: 'shorts-feed', category, priority: category === 'all' ? 7 : 6 }
          );
        }
      }
    } catch {
      /* 静默失败 */
    }
  }

  // 预热当前分类前 N 部高概率点击短剧的首个播放分片
  const preloadCount = Math.min(settings.shortsPreloadCount, items.length);
  if (preloadCount > 0 && !opts?.signal?.aborted) {
    void ensurePersistentStorage();
    const proxyPlayback = useAppStore.getState().proxyPlayback;
    for (let i = 0; i < preloadCount; i++) {
      if (opts?.signal?.aborted) break;
      const it = items[i];
      const epUrl = it.episodes?.[0] || it.videoUrl;
      if (!epUrl) continue;
      await warmM3u8Segments(
        epUrl,
        `short:${it.id}:0`,
        6,
        2,
        proxyPlayback,
        settings,
        opts?.signal
      );
    }
  }

  // 同时闲置预测速前 16 条短剧（含备用源），进入短剧大厅直接展示绿/黄/红速度徽章
  if (items.length > 0 && !opts?.signal?.aborted) {
    await prewarmShortsSpeeds(items, { signal: opts?.signal, limit: 16 });
  }

  return items.length;
}

/** 闲置预测速：为未测或超过 6 小时的短剧（含备用源）提前探活并写入全局探测缓存 */
export async function prewarmShortsSpeeds(
  items: ShortFeedItem[],
  opts?: { signal?: AbortSignal; limit?: number }
): Promise<number> {
  const limit = opts?.limit ?? 16;
  const now = Date.now();
  const cached = useAppStore.getState().liveProbeResults;
  const candidateUrls: string[] = [];
  const seen = new Set<string>();

  for (const it of items) {
    const urls = [
      it.episodes?.[0] || it.videoUrl,
      ...((it.altSources || []).slice(1, 3).map((v) => v.episodes?.[0] || v.videoUrl)),
    ];
    for (const u of urls) {
      if (!u || seen.has(u)) continue;
      seen.add(u);
      const existing = cached[u];
      if (!existing || now - existing.timestamp >= LIVE_PROBE_TTL_MS) {
        candidateUrls.push(u);
        if (candidateUrls.length >= limit) break;
      }
    }
    if (candidateUrls.length >= limit) break;
  }

  if (candidateUrls.length === 0 || opts?.signal?.aborted) return 0;

  const batch: Record<
    string,
    {
      ok: boolean;
      ms?: number;
      level?: 'segment' | 'manifest' | 'head';
      error?: string;
      codec?: string;
      timedOut?: boolean;
      kbps?: number;
      timestamp: number;
    }
  > = {};
  let probed = 0;
  try {
    await api.liveProbeStream(
      candidateUrls,
      (r) => {
        probed += 1;
        batch[r.url] = {
          ok: r.ok,
          ms: r.ms,
          level: r.level,
          error: r.error,
          codec: r.codec,
          timedOut: r.timedOut,
          kbps: r.kbps,
          timestamp: Date.now(),
        };
      },
      opts?.signal
    );
  } catch {
    /* 闲置测速失败静默跳过 */
  }
  if (Object.keys(batch).length > 0) {
    useAppStore.getState().setLiveProbeResults(batch);
  }
  return probed;
}

/** 闲置预测速（点播源）：批量小步检测未测或过期（>6小时）的点播采集站延迟，让搜索与最快播直接命中最快源 */
export async function prewarmVodSourceHealth(opts?: { signal?: AbortSignal; batchSize?: number }): Promise<number> {
  const settings = loadCacheSettings();
  if (!settings.enabled) return 0;
  const store = useAppStore.getState();
  const now = Date.now();
  const ttlMs = 6 * 60 * 60 * 1000;
  const staleSources: SourceConfig[] = [];
  const seen = new Set<string>();

  for (const k of store.selectedKeys) {
    const src = resolveSource(store, k);
    if (!src || !src.url || seen.has(src.key)) continue;
    seen.add(src.key);
    const h = store.sourceHealth[src.key];
    if (h?.permanent === true || (h?.disabledUntil ?? 0) > now) continue;
    if (!h || now - h.timestamp >= ttlMs) {
      staleSources.push(src);
      if (staleSources.length >= (opts?.batchSize ?? 4)) break;
    }
  }

  if (staleSources.length === 0 || opts?.signal?.aborted) return 0;

  let checked = 0;
  const outcomes: SourceSearchOutcome[] = [];
  await Promise.allSettled(
    staleSources.map(async (src) => {
      try {
        const res = await fetch('/api/source/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: src.url }),
          signal: opts?.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; ms?: number; error?: string; timedOut?: boolean };
        outcomes.push({
          sourceKey: src.key,
          ok: Boolean(data.ok),
          list: [],
          ms: typeof data.ms === 'number' ? data.ms : undefined,
          error: data.error,
          timedOut: data.timedOut,
        });
        checked += 1;
      } catch {
        /* 忽略 */
      }
    })
  );
  if (outcomes.length > 0) {
    useAppStore.getState().recordSourceHealth(outcomes);
  }
  return checked;
}

/** 闲置预加载音乐大厅热门榜单 */
export async function prewarmMusicChart(
  type: string,
  opts?: { signal?: AbortSignal; hasLx?: boolean }
): Promise<number> {
  const settings = loadCacheSettings();
  if (!settings.enabled) return 0;
  const cacheKey = buildMusicChartCacheKey(type, Boolean(opts?.hasLx));
  const hit = await getSmartCache<MusicTrack[]>(cacheKey);
  if (hit && !hit.stale && hit.data.length > 0) return hit.data.length;

  try {
    const sp = new URLSearchParams({ type });
    if (opts?.hasLx) sp.set('hasLx', '1');
    const res = await fetch(`/api/music/chart?${sp.toString()}`, { signal: opts?.signal });
    if (!res.ok) return 0;
    const data = (await res.json()) as { list?: MusicTrack[] };
    const list = data.list ?? [];
    if (list.length > 0) {
      await setSmartCache(cacheKey, list, {
        kind: 'music-chart',
        category: `music-${type}`,
        priority: type === 'hot' || type === 'douyin' ? 7 : 5,
      });
    }
    return list.length;
  } catch {
    return 0;
  }
}

/** 闲置预加载音乐大厅 1080P 高清 MV 首屏清单 */
export async function prewarmMusicMv(opts?: { signal?: AbortSignal }): Promise<number> {
  const settings = loadCacheSettings();
  if (!settings.enabled) return 0;
  const cacheKey = buildMusicMvCacheKey('all', '全部');
  const hit = await getSmartCache<{ list: MusicMvItem[]; hasMore: boolean }>(cacheKey);
  if (hit && !hit.stale && hit.data?.list?.length > 0) return hit.data.list.length;

  try {
    const res = await fetch('/api/music/mv?mode=all&area=%E5%85%A8%E9%83%A8&limit=36&offset=0', {
      signal: opts?.signal,
    });
    if (!res.ok) return 0;
    const data = (await res.json()) as { list?: MusicMvItem[]; hasMore?: boolean };
    const list = data.list ?? [];
    if (list.length > 0) {
      await setSmartCache(
        cacheKey,
        { list, hasMore: Boolean(data.hasMore) },
        { kind: 'music-mv', category: 'mv-all', priority: 5 }
      );
    }
    return list.length;
  } catch {
    return 0;
  }
}

/**
 * 预热「在追的剧」（观看历史最近 3 部）：
 * 提前拉取详情、定位续播/下一集并写入前端 IndexedDB + 分片头缓冲。
 */
export async function prewarmWatchingHistory(opts?: { signal?: AbortSignal; limit?: number }): Promise<number> {
  const settings = loadCacheSettings();
  if (!settings.enabled) return 0;

  let entries = [];
  try {
    entries = await db.history.orderBy('timestamp').reverse().limit(opts?.limit ?? 3).toArray();
  } catch {
    return 0;
  }
  if (entries.length === 0) return 0;

  void ensurePersistentStorage();
  const state = useAppStore.getState();
  let warmedCount = 0;

  for (const h of entries) {
    if (opts?.signal?.aborted) break;
    const src = resolveSource(state, h.sourceKey) ?? (h.sourceUrl ? { key: h.sourceKey, name: h.sourceKey, url: h.sourceUrl } : null);
    if (!src?.url) continue;

    const detailKey = buildVodDetailCacheKey(h.sourceKey, h.vodId);
    let detail = (await getSmartCache<{ episodes: string[] }>(detailKey))?.data ?? null;
    if (!detail) {
      try {
        const fetched = await api.detail(h.vodId, src, opts?.signal);
        if (fetched?.episodes?.length) {
          detail = { episodes: fetched.episodes };
          await setSmartCache(detailKey, fetched, {
            kind: 'vod-detail',
            category: 'watching',
            priority: 10,
          });
        }
      } catch {
        continue;
      }
    }
    if (!detail?.episodes?.length) continue;

    // 已经看到当前集 80% 以上 -> 优先预热下一集；否则预热当前集开头/续播
    const progressRatio = h.duration > 0 ? h.playbackPosition / h.duration : 0;
    const targetIdx =
      progressRatio >= 0.8 && h.episodeIndex + 1 < detail.episodes.length
        ? h.episodeIndex + 1
        : Math.min(h.episodeIndex, detail.episodes.length - 1);
    const epUrl = detail.episodes[targetIdx];
    if (!epUrl) continue;

    const ok = await warmM3u8Segments(
      epUrl,
      `${h.sourceKey}:${h.vodId}:${targetIdx}`,
      10,
      4,
      state.proxyPlayback,
      settings,
      opts?.signal
    );
    if (ok) warmedCount += 1;
  }

  return warmedCount;
}

/** 设置页「立即智能预热」一键触发：顺序预热在追剧集 + 短剧核心分类 + 音乐榜单 + 点播测速，避免网络拥堵 */
export async function runFullSmartPrewarmPass(signal?: AbortSignal): Promise<{ watching: number; shorts: number }> {
  await clearExpiredAllCaches();
  const watching = await prewarmWatchingHistory({ signal, limit: 3 });
  const cats = ['all', 'liveaction', 'urban', 'ancient', 'anime2d3d'];
  let shorts = 0;
  for (const c of cats) {
    if (signal?.aborted) break;
    shorts += await prewarmShortsCategory(c, { signal });
  }
  if (!signal?.aborted) {
    await Promise.allSettled([
      prewarmVodSourceHealth({ signal, batchSize: 6 }),
      prewarmMusicChart('hot', { signal }),
      prewarmMusicChart('douyin', { signal }),
      prewarmMusicMv({ signal }),
    ]);
  }
  return { watching, shorts };
}
