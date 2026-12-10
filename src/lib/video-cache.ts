import { db } from './db';
import { documentBaseURI } from './m3u8';

/**
 * 视频片段本地缓存层。
 *
 * 职责边界：Cache Storage 读写 + IndexedDB（Dexie segmentMeta 表）元数据 + 两轮 LRU 淘汰。
 * 不做任何与播放器状态相关的判断，因此预取循环可以在视频暂停、页面切到后台时继续工作。
 *
 * 为什么不用 Service Worker：
 *   1. 播放器本来就在替换 hls.js 的 loader（广告过滤 + 缓存命中），叠加 cache-first 零注册成本；
 *   2. 跨域片段经 SW 拦截拿到的是 opaque response，cache.put 存不了内容；
 *   3. 无 SW 也无跨域 opaque 问题：预取侧与 loader 侧对同一分片生成字节一致的 key（见下）。
 *
 * key 一致性是缓存命中的前提：hls.js loader 请求分片时的 context.url 与预取器
 * 解析出的分片地址，都必须经 `new URL()` 归一化（抹平默认端口/百分号编码差异）。
 * 播放列表走代理改写形式（/api/proxy?url=…）时分片也是**本站根相对串**，
 * 不带基址的 `new URL()` 会原样放过——必须锚到文档基址才与绝对形式收敛为同一个 key。
 */

export const VIDEO_CACHE_NAME = 'libretv-video-v1';
const META_FLUSH_DEBOUNCE_MS = 30_000;

export type CacheEvictionPolicy = 'pin-recent' | 'lru' | 'lfu' | 'fifo';

export interface CacheSettings {
  enabled: boolean;
  /** 前向预取窗口（秒）：从当前播放位置铺到多远；0 = 无限铺满到片尾 */
  horizonSeconds: number;
  /** 单集缓存上限（字节） */
  maxBytesPerEpisode: number;
  /** 视频分片全局缓存上限（字节） */
  maxTotalBytes: number;
  /** 设备闲置时自动预缓存（在追剧集下一集 + 短剧各分类前排 + 首页高频片单） */
  idlePreCacheEnabled: boolean;
  /** 移动网络下是否也允许闲置预缓存（默认 false：仅 Wi-Fi/宽带且非省流时预缓存） */
  idlePreCacheOnCellular: boolean;
  /** 片单 / 短剧目录 / 详情预缓存上限（字节，默认 64 MB） */
  metadataMaxBytes: number;
  /** 片单 / 短剧预缓存有效期（毫秒，默认 6 小时） */
  metadataTtlMs: number;
  /** 视频分片最长保留天数（0 = 不按时间失效，默认 7 天） */
  videoTtlDays: number;
  /** 空间淘汰策略：pin-recent（优先保在追/收藏，其余 LRU）| lru | lfu | fifo */
  evictionPolicy: CacheEvictionPolicy;
  /** 短剧大厅每个分类在闲置时提前预热前 N 部剧的视频片段（0 = 不预热视频片段，默认 6） */
  shortsPreloadCount: number;
}

export const DEFAULT_CACHE_SETTINGS: CacheSettings = {
  enabled: true,
  horizonSeconds: 300,
  maxBytesPerEpisode: 800 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  idlePreCacheEnabled: true,
  idlePreCacheOnCellular: false,
  metadataMaxBytes: 64 * 1024 * 1024,
  metadataTtlMs: 6 * 60 * 60 * 1000,
  videoTtlDays: 7,
  evictionPolicy: 'pin-recent',
  shortsPreloadCount: 6,
};

const SETTINGS_KEY = 'libretv-video-cache-settings';
const VALID_POLICIES = new Set<CacheEvictionPolicy>(['pin-recent', 'lru', 'lfu', 'fifo']);

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function normalizeCacheSettings(input: unknown): CacheSettings {
  const raw = (input ?? {}) as Partial<CacheSettings>;
  const policy = raw.evictionPolicy && VALID_POLICIES.has(raw.evictionPolicy)
    ? raw.evictionPolicy
    : DEFAULT_CACHE_SETTINGS.evictionPolicy;
  return {
    enabled: raw.enabled !== false,
    // 0 = 无限（铺满到片尾）；否则 60s ~ 7200s
    horizonSeconds: raw.horizonSeconds === 0 ? 0 : clamp(raw.horizonSeconds ?? DEFAULT_CACHE_SETTINGS.horizonSeconds, 60, 7200),
    maxBytesPerEpisode: clamp(raw.maxBytesPerEpisode ?? DEFAULT_CACHE_SETTINGS.maxBytesPerEpisode, 50 * 1024 * 1024, 8 * 1024 * 1024 * 1024),
    maxTotalBytes: clamp(raw.maxTotalBytes ?? DEFAULT_CACHE_SETTINGS.maxTotalBytes, 100 * 1024 * 1024, 20 * 1024 * 1024 * 1024),
    idlePreCacheEnabled: raw.idlePreCacheEnabled !== false,
    idlePreCacheOnCellular: Boolean(raw.idlePreCacheOnCellular),
    metadataMaxBytes: clamp(raw.metadataMaxBytes ?? DEFAULT_CACHE_SETTINGS.metadataMaxBytes, 8 * 1024 * 1024, 256 * 1024 * 1024),
    metadataTtlMs: clamp(raw.metadataTtlMs ?? DEFAULT_CACHE_SETTINGS.metadataTtlMs, 30 * 60 * 1000, 72 * 60 * 60 * 1000),
    videoTtlDays: raw.videoTtlDays === 0 ? 0 : clamp(raw.videoTtlDays ?? DEFAULT_CACHE_SETTINGS.videoTtlDays, 1, 90),
    evictionPolicy: policy,
    shortsPreloadCount: raw.shortsPreloadCount === 0 ? 0 : clamp(raw.shortsPreloadCount ?? DEFAULT_CACHE_SETTINGS.shortsPreloadCount, 1, 15),
  };
}

export function loadCacheSettings(): CacheSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return normalizeCacheSettings(raw ? JSON.parse(raw) : undefined);
  } catch {
    return { ...DEFAULT_CACHE_SETTINGS };
  }
}

export function saveCacheSettings(next: Partial<CacheSettings>): CacheSettings {
  const merged = normalizeCacheSettings({ ...loadCacheSettings(), ...next });
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  } catch { /* 隐私模式等场景忽略 */ }
  return merged;
}

/**
 * 分片缓存 key：归一化成绝对地址（两侧一致，缓存命中的前提）。
 * 以文档基址作基线，本站根相对的代理形式与绝对形式才会收敛到同一个串。
 */
export function buildSegmentCacheKey(segmentUrl: string): string {
  try {
    return new URL(segmentUrl, documentBaseURI()).href;
  } catch {
    return segmentUrl;
  }
}

function cacheStore(): CacheStorage | undefined {
  return typeof caches !== 'undefined' ? caches : undefined;
}

/** 请求持久化存储（避免浏览器在磁盘压力下清掉缓存；失败静默，不影响功能） */
export async function ensurePersistentStorage(): Promise<void> {
  try {
    if (navigator.storage?.persist) await navigator.storage.persist();
  } catch { /* 忽略 */ }
}

export async function hasCachedSegment(key: string): Promise<boolean> {
  const store = cacheStore();
  if (!store) return false;
  try {
    const cache = await store.open(VIDEO_CACHE_NAME);
    const hit = await cache.match(key);
    return !!hit;
  } catch {
    return false;
  }
}

export interface CachedFragment {
  data: ArrayBuffer;
  /** 预取时记录的真实耗时（毫秒），供 loader 合成 hls.js stats */
  costMs: number;
}

export async function readCachedSegment(key: string): Promise<CachedFragment | null> {
  const store = cacheStore();
  if (!store) return null;
  try {
    const cache = await store.open(VIDEO_CACHE_NAME);
    const hit = await cache.match(key);
    if (!hit) return null;
    const data = await hit.arrayBuffer();
    const meta = await db.segmentMeta.get(key);
    return { data, costMs: meta?.costMs ?? 150 };
  } catch {
    return null;
  }
}

export type CachePutResult = 'ok' | 'quota' | 'failed';

/** 写入分片：QuotaExceeded 时先触发淘汰再重试一次 */
export async function putCachedSegmentResilient(
  key: string,
  buffer: ArrayBuffer,
  opts: { episodeKey: string; index: number; costMs: number; settings: CacheSettings; priority?: number }
): Promise<CachePutResult> {
  const store = cacheStore();
  if (!store) return 'failed';
  const bytes = buffer.byteLength;
  const now = Date.now();
  const put = async (): Promise<CachePutResult> => {
    try {
      const cache = await store.open(VIDEO_CACHE_NAME);
      const headers = new Headers({ 'Content-Type': 'video/mp2t', 'Content-Length': String(bytes) });
      await cache.put(key, new Response(buffer.slice(0), { headers }));
      await db.segmentMeta.put({
        key,
        episodeKey: opts.episodeKey,
        index: opts.index,
        bytes,
        costMs: Math.max(1, Math.round(opts.costMs)),
        lastAccess: now,
        createdAt: now,
        hitCount: 1,
        priority: opts.priority ?? 0,
      });
      return 'ok';
    } catch (err) {
      return err instanceof DOMException && err.name === 'QuotaExceededError' ? 'quota' : 'failed';
    }
  };

  const first = await put();
  if (first !== 'quota') return first;
  await enforceQuota(opts.settings);
  return put();
}

function compareSegmentsByPolicy(
  a: { lastAccess: number; createdAt?: number; hitCount?: number; priority?: number; episodeKey: string },
  b: { lastAccess: number; createdAt?: number; hitCount?: number; priority?: number; episodeKey: string },
  policy: CacheEvictionPolicy,
  pinnedPrefixes: Set<string>,
): number {
  if (policy === 'fifo') {
    return (a.createdAt ?? a.lastAccess) - (b.createdAt ?? b.lastAccess);
  }
  if (policy === 'lfu') {
    const diff = (a.hitCount ?? 1) - (b.hitCount ?? 1);
    return diff !== 0 ? diff : a.lastAccess - b.lastAccess;
  }
  if (policy === 'pin-recent') {
    const aPrefix = a.episodeKey.split(':').slice(0, 2).join(':');
    const bPrefix = b.episodeKey.split(':').slice(0, 2).join(':');
    const aPin = (a.priority ?? 0) >= 8 || pinnedPrefixes.has(aPrefix) ? 1 : 0;
    const bPin = (b.priority ?? 0) >= 8 || pinnedPrefixes.has(bPrefix) ? 1 : 0;
    if (aPin !== bPin) return aPin - bPin; // 非钉选的先淘汰
  }
  return a.lastAccess - b.lastAccess;
}

/**
 * 过期清理 + 策略化配额淘汰：
 * 0 优先淘汰超过保留天数的过期分片；
 * 1 按剧集分组控制单集上限；
 * 2 全局按所选淘汰策略（智能追剧优先 / LRU / LFU / FIFO）收敛至总量上限以内。
 */
export async function enforceQuota(settings?: CacheSettings): Promise<number> {
  const conf = settings ?? loadCacheSettings();
  const store = cacheStore();
  if (!store) return 0;
  try {
    const cache = await store.open(VIDEO_CACHE_NAME);
    const now = Date.now();
    const pinnedPrefixes = new Set<string>();
    if (conf.evictionPolicy === 'pin-recent') {
      try {
        const recentHistory = await db.history.orderBy('timestamp').reverse().limit(30).toArray();
        for (const h of recentHistory) {
          pinnedPrefixes.add(`${h.sourceKey}:${h.vodId}`);
        }
      } catch { /* 测试或无历史表时忽略 */ }
    }

    let metas = await db.segmentMeta.toArray();
    let removed = 0;

    const remove = async (key: string) => {
      await cache.delete(key);
      await db.segmentMeta.delete(key);
      removed += 1;
    };

    // 0) 过期清理
    if (conf.videoTtlDays > 0) {
      const cutoff = now - conf.videoTtlDays * 86_400_000;
      const alive: typeof metas = [];
      for (const m of metas) {
        if ((m.createdAt ?? m.lastAccess) < cutoff) {
          await remove(m.key);
        } else {
          alive.push(m);
        }
      }
      metas = alive;
    }

    // ① 单集上限
    const byEpisode = new Map<string, typeof metas>();
    for (const m of metas) {
      const list = byEpisode.get(m.episodeKey) ?? [];
      list.push(m);
      byEpisode.set(m.episodeKey, list);
    }
    for (const list of byEpisode.values()) {
      let bytes = list.reduce((sum, m) => sum + m.bytes, 0);
      if (bytes <= conf.maxBytesPerEpisode) continue;
      const sorted = [...list].sort((a, b) => compareSegmentsByPolicy(a, b, conf.evictionPolicy, pinnedPrefixes));
      for (const m of sorted) {
        if (bytes <= conf.maxBytesPerEpisode) break;
        bytes -= m.bytes;
        await remove(m.key);
      }
    }

    // ② 全局上限
    const remaining = await db.segmentMeta.toArray();
    let total = remaining.reduce((sum, m) => sum + m.bytes, 0);
    if (total > conf.maxTotalBytes) {
      const sorted = remaining.sort((a, b) => compareSegmentsByPolicy(a, b, conf.evictionPolicy, pinnedPrefixes));
      for (const m of sorted) {
        if (total <= conf.maxTotalBytes) break;
        total -= m.bytes;
        await remove(m.key);
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/** 命中/读取时刷新 lastAccess 与 hitCount；30s 内同 key 只写一次，避免高频写放大 */
const touchTimers = new Map<string, number>();
export async function touchMeta(key: string): Promise<void> {
  const now = Date.now();
  const last = touchTimers.get(key) ?? 0;
  if (now - last < META_FLUSH_DEBOUNCE_MS) return;
  touchTimers.set(key, now);
  try {
    const meta = await db.segmentMeta.get(key);
    if (meta) await db.segmentMeta.update(key, { lastAccess: now, hitCount: (meta.hitCount ?? 1) + 1 });
  } catch { /* 忽略 */ }
}

export interface CacheSummary {
  segments: number;
  bytes: number;
  episodes: number;
}

export async function getCacheSummary(): Promise<CacheSummary> {
  try {
    const metas = await db.segmentMeta.toArray();
    return {
      segments: metas.length,
      bytes: metas.reduce((sum, m) => sum + m.bytes, 0),
      episodes: new Set(metas.map((m) => m.episodeKey)).size,
    };
  } catch {
    return { segments: 0, bytes: 0, episodes: 0 };
  }
}

export async function clearVideoCache(): Promise<void> {
  const store = cacheStore();
  try {
    if (store) await store.delete(VIDEO_CACHE_NAME);
    await db.segmentMeta.clear();
  } catch { /* 忽略 */ }
}

export async function deleteEpisodeCache(episodeKey: string): Promise<void> {
  const store = cacheStore();
  try {
    const metas = await db.segmentMeta.where('episodeKey').equals(episodeKey).toArray();
    if (store) {
      const cache = await store.open(VIDEO_CACHE_NAME);
      await Promise.all(metas.map((m) => cache.delete(m.key)));
    }
    await db.segmentMeta.bulkDelete(metas.map((m) => m.key));
  } catch { /* 忽略 */ }
}
