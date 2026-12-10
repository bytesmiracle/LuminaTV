import { api } from './client-api';
import { db, type MediaCacheEntry } from './db';
import { parseM3u8Playlist } from './m3u8-parse';
import { isAdultSourceConfig } from './adult-filter';
import { resolveSource, useAppStore } from './store';
import type { ShortFeedItem, SourceConfig } from './types';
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
  return `shorts:feed:${category}:p${page}:${sourceSig}:${customFeedUrl ? customFeedUrl.slice(-24) : 'std'}`;
}

export function buildVodDetailCacheKey(sourceKey: string, vodId: string): string {
  return `vod:detail:${sourceKey}_${vodId}`;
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
    await enforceSmartCacheQuota(settings);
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

  return items.length;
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

/** 设置页「立即智能预热」一键触发：顺序预热在追剧集 + 短剧核心分类，避免网络拥堵 */
export async function runFullSmartPrewarmPass(signal?: AbortSignal): Promise<{ watching: number; shorts: number }> {
  await clearExpiredAllCaches();
  const watching = await prewarmWatchingHistory({ signal, limit: 3 });
  const cats = ['all', 'liveaction', 'urban', 'ancient', 'anime2d3d'];
  let shorts = 0;
  for (const c of cats) {
    if (signal?.aborted) break;
    shorts += await prewarmShortsCategory(c, { signal });
  }
  return { watching, shorts };
}
