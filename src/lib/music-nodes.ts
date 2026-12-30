/**
 * 云端自动保活的音乐解析节点与在线电台管理（对应 sources/music-nodes.json）。
 * GitHub Actions 每日自动测活可用公共 Meting 节点与在线电台并按延迟排序，桌面端每 30 分钟静默同步。
 */
import { CURATED_RADIO_STATIONS, type MusicTrack } from './music-providers';

export const DEFAULT_METING_NODES: string[] = [
  'https://api.injahow.cn/meting/',
  'https://api.qijieya.cn/meting/',
  'https://api.i-meto.com/meting/api',
];

const REMOTE_MANIFEST_URLS = [
  'https://cdn.jsdelivr.net/gh/bytesmiracle/LuminaTV@main/sources/music-nodes.json',
  'https://raw.githubusercontent.com/bytesmiracle/LuminaTV/main/sources/music-nodes.json',
];

const REFRESH_INTERVAL_MS = 30 * 60 * 1000;
let cachedNodes: string[] = [...DEFAULT_METING_NODES];
let cachedRadios: MusicTrack[] = [...CURATED_RADIO_STATIONS];
let lastFetchedAt = 0;
let inflight: Promise<void> | null = null;

function sanitizeNodeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const list: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!/^https:\/\/[a-z0-9.-]+\//i.test(trimmed)) continue;
    if (!list.includes(trimmed)) list.push(trimmed);
  }
  return list;
}

function sanitizeRadioList(raw: unknown): MusicTrack[] {
  if (!Array.isArray(raw)) return [];
  const list: MusicTrack[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const directUrl = typeof item.directUrl === 'string' ? item.directUrl.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || !/^https?:\/\//i.test(directUrl) || seen.has(directUrl)) continue;
    seen.add(directUrl);
    list.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `cloud_radio_${i}`,
      name,
      artist: typeof item.artist === 'string' && item.artist.trim() ? item.artist.trim() : '在线电台',
      album: typeof item.album === 'string' && item.album.trim() ? item.album.trim() : '在线广播',
      source: 'radio',
      directUrl,
      isRadio: true,
    });
  }
  return list;
}

async function refreshRemoteManifest(): Promise<void> {
  for (const url of REMOTE_MANIFEST_URLS) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { metingNodes?: unknown; radioStations?: unknown };
      const parsedNodes = sanitizeNodeList(json?.metingNodes);
      if (parsedNodes.length > 0) {
        const merged = [...parsedNodes];
        for (const fb of DEFAULT_METING_NODES) {
          if (!merged.includes(fb)) merged.push(fb);
        }
        cachedNodes = merged;
      }
      const parsedRadios = sanitizeRadioList(json?.radioStations);
      if (parsedRadios.length > 0) {
        cachedRadios = parsedRadios;
      }
      return;
    } catch {
      // 尝试下一个 CDN 节点
    }
  }
}

function triggerBackgroundRefresh(force = false): Promise<void> {
  const now = Date.now();
  if ((force || now - lastFetchedAt > REFRESH_INTERVAL_MS) && !inflight) {
    lastFetchedAt = now;
    inflight = refreshRemoteManifest().finally(() => {
      inflight = null;
    });
  }
  return inflight ?? Promise.resolve();
}

/**
 * 获取当前最新可用 Meting 节点列表（非阻塞触发后台 30 分钟定时刷新）。
 */
export function getMetingNodes(): string[] {
  void triggerBackgroundRefresh(false);
  return cachedNodes;
}

/**
 * 获取当前最新测活的在线电台列表（forceRefresh 时等待云端同步完成，离线自动回退内置列表）。
 */
export async function getRadioStations(forceRefresh = false): Promise<MusicTrack[]> {
  if (forceRefresh || lastFetchedAt === 0) {
    await triggerBackgroundRefresh(forceRefresh);
  } else {
    void triggerBackgroundRefresh(false);
  }
  return cachedRadios.length > 0 ? cachedRadios : CURATED_RADIO_STATIONS;
}
