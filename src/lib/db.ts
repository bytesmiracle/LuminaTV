import Dexie, { type EntityTable } from 'dexie';
import type { SourceConfig } from './types';
// 仅类型引入：store.ts 运行时会引用本模块，反向只取类型不会形成运行时循环
import type { LiveProbeEntry } from './store';
import { PERSIST_KEY, flushPendingPersist } from './persist-storage';

/**
 * IndexedDB 持久化（替代旧版 localStorage 数据库）：
 * - 观看历史不再冗余存储全集 URL 列表（旧版长剧 × 50 条极易撑爆 5MB 配额），
 *   只存定位信息（sourceKey+vodId+index），进入播放页时按需重新拉详情，
 *   顺带免费获得「剧集更新同步」能力。
 * - v2：直播测活缓存从 localStorage（随 zustand persist 整体重写）迁入独立表，
 *   高频写入不再拖累设置快照的序列化。
 */

export interface HistoryEntry {
  /** 主键：`${sourceKey}_${vodId}` */
  id: string;
  sourceKey: string;
  sourceUrl?: string;
  vodId: string;
  title: string;
  pic?: string;
  episodeIndex: number;
  totalEpisodes: number;
  playbackPosition: number;
  duration: number;
  timestamp: number;
}

export interface ProgressEntry {
  key: string; // `${sourceKey}_${vodId}_${episodeIndex}`
  position: number;
  duration: number;
  updatedAt: number;
}

export interface SearchHistoryEntry {
  text: string;
  timestamp: number;
}

export interface SegmentMetaEntry {
  /** Cache Storage 中的 key（归一化的分片绝对地址，或同源代理地址） */
  key: string;
  /** 所属剧集：`${source}:${vodId}:${episodeIndex}`，用于按集淘汰 */
  episodeKey: string;
  /** 片段序号（1 基，便于排查） */
  index: number;
  bytes: number;
  /** 预取时记录的真实耗时（毫秒），loader 命中缓存时合成进 hls.js stats 防 ABR 误判 */
  costMs: number;
  lastAccess: number;
  /** 首次写入时间（FIFO 与过期淘汰依据；旧版缺失时回退 lastAccess） */
  createdAt?: number;
  /** 命中次数（LFU 淘汰依据；旧版缺失时按 1 计） */
  hitCount?: number;
  /** 预缓存优先级：10 = 在追/收藏钉选；5 = 短剧前排预热；0 = 普通播看 */
  priority?: number;
}

export interface MediaCacheEntry {
  /** 缓存键，例如 shorts:feed:all:p1:... 或 vod:detail:sourceKey_vodId */
  key: string;
  /** 缓存类型 */
  kind: 'shorts-feed' | 'vod-detail' | 'search-top' | 'music-chart' | 'music-mv' | 'portal-feed';
  /** 所属分类/分组标识 */
  category: string;
  /** 优先级：10 = 在追/收藏钉选；6 = 短剧前排；2 = 普通 */
  priority: number;
  /** JSON 序列化后的业务载荷 */
  payload: string;
  /** 占用字节估算 */
  bytes: number;
  createdAt: number;
  lastAccess: number;
  hitCount: number;
  expiresAt: number;
}

export type DownloadStatus = 'waiting' | 'downloading' | 'paused' | 'completed' | 'error';

export interface DownloadTaskEntry {
  id: string;
  /** 播放页 m3u8 地址（直连或代理形式，入队时的原样） */
  url: string;
  title: string;
  /** 输出格式 */
  format: 'TS' | 'MP4';
  status: DownloadStatus;
  /**
   * 是否已确认落盘：FS Access 直写为 true；内存聚合只能「发起」浏览器下载、
   * 拿不到任何回执，故为 false（issue #977）。旧记录没有这个字段，
   * 按 undefined 处理——等同已完成，不再补判。
   */
  savedToDisk?: boolean;
  finished: number;
  total: number;
  errorNum: number;
  createdAt: number;
  updatedAt: number;
}

export const db = new Dexie('libretv') as Dexie & {
  history: EntityTable<HistoryEntry, 'id'>;
  progress: EntityTable<ProgressEntry, 'key'>;
  searchHistory: EntityTable<SearchHistoryEntry, 'text'>;
  liveProbe: EntityTable<LiveProbeEntry & { url: string }, 'url'>;
  segmentMeta: EntityTable<SegmentMetaEntry, 'key'>;
  mediaCache: EntityTable<MediaCacheEntry, 'key'>;
  downloads: EntityTable<DownloadTaskEntry, 'id'>;
};

db.version(1).stores({
  history: 'id, timestamp',
  progress: 'key, updatedAt',
  searchHistory: 'text, timestamp',
});

// v2 仅新增表；Dexie 会自动继承低版本的表结构
db.version(2).stores({
  liveProbe: 'url',
});

// v3：视频片段缓存元数据（Cache Storage 存字节、这里存 LRU 索引）与离线下载任务
db.version(3).stores({
  segmentMeta: 'key, episodeKey, lastAccess',
  downloads: 'id, createdAt',
});

// v4：智能片单/短剧/详情预缓存表（支持 TTL 失效与多策略淘汰）
db.version(4).stores({
  mediaCache: 'key, kind, category, expiresAt, lastAccess, createdAt, priority',
});

export const MAX_HISTORY = 100;
export const MAX_SEARCH_HISTORY = 10;

export async function upsertHistory(entry: Omit<HistoryEntry, 'id'>): Promise<void> {
  const id = `${entry.sourceKey}_${entry.vodId}`;
  const existing = await db.history.get(id);
  const sameEpisode = existing?.episodeIndex === entry.episodeIndex;
  const merged: HistoryEntry = {
    ...existing,
    ...entry,
    id,
    playbackPosition:
      entry.playbackPosition > 10
        ? entry.playbackPosition
        : sameEpisode
          ? (existing?.playbackPosition ?? 0)
          : 0,
    duration: entry.duration || (sameEpisode ? existing?.duration || 0 : 0),
    timestamp: Date.now(),
  };
  await db.history.put(merged);
  // 淘汰最旧记录
  const count = await db.history.count();
  if (count > MAX_HISTORY) {
    const oldest = await db.history.orderBy('timestamp').limit(count - MAX_HISTORY).toArray();
    await db.history.bulkDelete(oldest.map((o) => o.id));
  }
  notifyHistoryChanged();
}

export async function updateHistoryProgress(
  sourceKey: string,
  vodId: string,
  position: number,
  duration: number
): Promise<void> {
  const id = `${sourceKey}_${vodId}`;
  const existing = await db.history.get(id);
  if (!existing) return;
  if (Math.abs(existing.playbackPosition - position) < 2 && Math.abs(existing.duration - duration) < 2) return;
  await db.history.update(id, {
    playbackPosition: position,
    duration,
    timestamp: Date.now(),
  });
}

const HISTORY_CHANGED_EVENT = 'luminatv:history-changed';

function notifyHistoryChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(HISTORY_CHANGED_EVENT));
  }
}

/** 订阅观看历史变更（新增 / 删除 / 清空），供首页「猜你在追」实时同步 */
export function onHistoryChanged(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(HISTORY_CHANGED_EVENT, listener);
  return () => window.removeEventListener(HISTORY_CHANGED_EVENT, listener);
}

export async function removeHistory(sourceKey: string, vodId: string): Promise<void> {
  await db.history.delete(`${sourceKey}_${vodId}`);
  notifyHistoryChanged();
}

export async function clearAllHistory(): Promise<void> {
  // 一并清进度表：否则从历史重新打开时可能取到已清空的旧进度
  await Promise.all([db.history.clear(), db.progress.clear()]);
  notifyHistoryChanged();
}

export function progressKeyOf(sourceKey: string, vodId: string, episodeIndex: number): string {
  return `${sourceKey}_${vodId}_${episodeIndex}`;
}

export async function saveProgress(sourceKey: string, vodId: string, episodeIndex: number, position: number, duration: number): Promise<void> {
  if (!duration || position < 1) return;
  await db.progress.put({
    key: progressKeyOf(sourceKey, vodId, episodeIndex),
    position,
    duration,
    updatedAt: Date.now(),
  });
}

export async function clearProgress(sourceKey: string, vodId: string, episodeIndex: number): Promise<void> {
  await db.progress.delete(progressKeyOf(sourceKey, vodId, episodeIndex));
}

export async function addSearchHistory(text: string): Promise<void> {
  const t = text.trim().slice(0, 50);
  if (!t) return;
  await db.searchHistory.put({ text: t, timestamp: Date.now() });
  const count = await db.searchHistory.count();
  if (count > MAX_SEARCH_HISTORY) {
    const oldest = await db.searchHistory.orderBy('timestamp').limit(count - MAX_SEARCH_HISTORY).toArray();
    await db.searchHistory.bulkDelete(oldest.map((o) => o.text));
  }
}

export async function removeSearchHistory(text: string): Promise<void> {
  await db.searchHistory.delete(text);
}

export async function clearSearchHistory(): Promise<void> {
  await db.searchHistory.clear();
}

/** 撤销「清空搜索记录」：按原时间戳回填，保持原有顺序 */
export async function restoreSearchHistory(entries: SearchHistoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await db.searchHistory.bulkPut(entries);
}

// —— 直播测活缓存（TTL 过滤由调用方负责，本层只管存取） ——

export async function loadLiveProbeResults(): Promise<Record<string, LiveProbeEntry>> {
  const rows = await db.liveProbe.toArray();
  const out: Record<string, LiveProbeEntry> = {};
  for (const r of rows) out[r.url] = r;
  return out;
}

export async function saveLiveProbeResults(entries: Record<string, LiveProbeEntry>): Promise<void> {
  const rows = Object.entries(entries).map(([url, e]) => ({ ...e, url }));
  if (rows.length > 0) await db.liveProbe.bulkPut(rows);
}

export async function clearLiveProbeResultsDb(): Promise<void> {
  await db.liveProbe.clear();
}

// —— 配置导入导出（兼容旧版 LibreTV-Settings JSON 结构的导出格式） ——

export async function exportConfig(): Promise<string> {
  // 导出前 flush：把节流缓冲中的最新设置落盘，避免导出的是 800ms 前的旧快照
  flushPendingPersist();
  const [history, progress] = await Promise.all([db.history.toArray(), db.progress.toArray()]);
  const settings = localStorage.getItem(PERSIST_KEY);

  const data: Record<string, unknown> = {
    viewingHistory: JSON.stringify(history),
    episodeProgress: JSON.stringify(progress),
  };
  if (settings) data[PERSIST_KEY] = settings;

  return JSON.stringify({
    name: 'LibreTV-Settings',
    time: Date.now().toString(),
    cfgVer: '2.0.0',
    data,
  });
}

const asRecords = (raw: unknown): Record<string, unknown>[] =>
  Array.isArray(raw) ? raw.filter((i): i is Record<string, unknown> => Boolean(i) && typeof i === 'object') : [];
const asNumber = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
/** 缺失或晚于当前的时间按当前时间处理，否则会永远排在最前 */
const asPastTime = (value: unknown, now: number): number => Math.min(asNumber(value, now), now);

/** 同时兼容 v2 导出结构（sourceKey/vodId/totalEpisodes/sourceUrl/pic）与 v1 旧版结构 */
export function normalizeImportedHistory(raw: unknown, now = Date.now()): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  for (const item of asRecords(raw)) {
    const sourceKey = String(item.sourceKey || item.sourceCode || item.sourceName || '');
    const vodId = String(item.vodId || item.vod_id || '');
    if (!sourceKey || !vodId) continue;
    out.push({
      id: `${sourceKey}_${vodId}`,
      sourceKey,
      sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : undefined,
      vodId,
      title: String(item.title || '未知视频'),
      pic: typeof item.pic === 'string' ? item.pic : undefined,
      episodeIndex: asNumber(item.episodeIndex, 0),
      totalEpisodes: asNumber(item.totalEpisodes, Array.isArray(item.episodes) ? item.episodes.length : 0),
      playbackPosition: asNumber(item.playbackPosition, 0),
      duration: asNumber(item.duration, 0),
      timestamp: asPastTime(item.timestamp, now),
    });
  }
  return out.sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_HISTORY);
}

/** 同一部片以最近一次观看的记录为准，总数不超过上限 */
export function mergeImportedHistory(existing: HistoryEntry[], imported: HistoryEntry[]): HistoryEntry[] {
  const byId = new Map(existing.map((h) => [h.id, h]));
  for (const h of imported) {
    const cur = byId.get(h.id);
    if (!cur || h.timestamp > cur.timestamp) byId.set(h.id, h);
  }
  return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_HISTORY);
}

export function normalizeImportedProgress(raw: unknown, now = Date.now()): ProgressEntry[] {
  return asRecords(raw)
    .filter((i) => typeof i.key === 'string' && i.key && asNumber(i.position, 0) > 0 && asNumber(i.duration, 0) > 0)
    .map((i) => ({
      key: i.key as string,
      position: i.position as number,
      duration: i.duration as number,
      updatedAt: asPastTime(i.updatedAt, now),
    }));
}

export async function importConfig(content: string): Promise<void> {
  const config = JSON.parse(content) as {
    name?: string;
    data?: Record<string, string>;
  };
  if (config.name !== 'LibreTV-Settings') throw new Error('配置文件格式不正确');
  const data = config.data || {};

  if (typeof data[PERSIST_KEY] === 'string') {
    // 关键：先 flush 节流缓冲中的旧状态再写导入配置，否则缓冲会在
    // 之后 flush 时用导入前的旧状态覆盖刚写入的配置（导入静默丢失）
    flushPendingPersist();
    localStorage.setItem(PERSIST_KEY, data[PERSIST_KEY]);
  }

  const parse = (key: string): unknown => (typeof data[key] === 'string' ? JSON.parse(data[key]) : []);
  const history = normalizeImportedHistory(parse('viewingHistory'));
  const progress = normalizeImportedProgress(parse('episodeProgress'));
  await db.transaction('rw', db.history, db.progress, async () => {
    const merged = mergeImportedHistory(await db.history.toArray(), history);
    await db.history.clear();
    await db.history.bulkPut(merged);
    const current = new Map((await db.progress.toArray()).map((p) => [p.key, p.updatedAt]));
    await db.progress.bulkPut(progress.filter((p) => p.updatedAt > (current.get(p.key) ?? 0)));
  });
  notifyHistoryChanged();
}

export type { SourceConfig };
