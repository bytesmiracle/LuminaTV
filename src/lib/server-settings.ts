import fs from 'node:fs';
import path from 'node:path';
import type { SourceConfig } from './types';
import type { DoubanCategory } from './douban-categories';

/**
 * 服务端共享配置（data/server-settings.json）：
 * 管理员在服务端/本机调整完点播源、直播源、订阅、成人过滤、广告过滤、代理播放等设置后，
 * 自动持久化到此文件；局域网手机/平板/电视访问时直接拉取并套用，无需重复配置。
 */
export interface SharedServerSettings {
  customAPIs?: SourceConfig[];
  selectedKeys?: string[];
  subscriptions?: Array<{
    url: string;
    name?: string;
    enabled?: boolean;
    refreshDays?: number;
  }>;
  liveSubscriptions?: Array<{
    url: string;
    name?: string;
    epg?: string;
    isProtected?: boolean;
    fromSubscriptions: string[];
  }>;
  liveSelectedUrls?: string[];
  yellowFilter?: boolean;
  adultSourcesEnabled?: boolean;
  adFilter?: boolean;
  doubanEnabled?: boolean;
  recommendSource?: 'douban' | 'bangumi' | 'hot-list';
  recommendSourceTouched?: boolean;
  doubanCategories?: DoubanCategory[];
  autoplayNext?: boolean;
  volumeBoost?: boolean;
  miniProgressBar?: boolean;
  proxyPlayback?: boolean;
  miniPlayerAutoPlay?: boolean;
  autoSkipSegments?: boolean;
  imageProxyMode?: 'direct' | 'proxy' | 'custom';
  imageProxyModeTouched?: boolean;
  customImageProxy?: string;
  coverAspect?: 'poster' | 'original';
  danmakuEnabled?: boolean;
  danmakuOpacity?: number;
  /** 局域网非管理员访客是否隐藏「设置」入口（默认 true：仅本机/已认证管理员可见） */
  hideLanGuestSettings?: boolean;
  updatedAt?: number;
}

const DATA_DIR = process.env.LUMINA_DATA_DIR
  ? path.resolve(process.env.LUMINA_DATA_DIR)
  : path.join(process.cwd(), 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'server-settings.json');

let cachedSettings: SharedServerSettings | null | undefined = undefined;
let cachedMtimeMs = -1;

const BOOLEAN_KEYS: ReadonlyArray<keyof SharedServerSettings> = [
  'yellowFilter',
  'adultSourcesEnabled',
  'adFilter',
  'doubanEnabled',
  'recommendSourceTouched',
  'autoplayNext',
  'volumeBoost',
  'miniProgressBar',
  'proxyPlayback',
  'miniPlayerAutoPlay',
  'autoSkipSegments',
  'imageProxyModeTouched',
  'danmakuEnabled',
  'hideLanGuestSettings',
];

function sanitizePatch(raw: unknown): SharedServerSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const input = raw as Record<string, unknown>;
  const out: SharedServerSettings = {};

  for (const key of BOOLEAN_KEYS) {
    if (typeof input[key] === 'boolean') {
      (out as Record<string, unknown>)[key] = input[key];
    }
  }

  if (input.recommendSource === 'douban' || input.recommendSource === 'bangumi' || input.recommendSource === 'hot-list') {
    out.recommendSource = input.recommendSource;
  }
  if (input.imageProxyMode === 'direct' || input.imageProxyMode === 'proxy' || input.imageProxyMode === 'custom') {
    out.imageProxyMode = input.imageProxyMode;
  }
  if (typeof input.customImageProxy === 'string' && input.customImageProxy.length <= 512) {
    out.customImageProxy = input.customImageProxy;
  }
  if (input.coverAspect === 'poster' || input.coverAspect === 'original') {
    out.coverAspect = input.coverAspect;
  }
  if (typeof input.danmakuOpacity === 'number' && Number.isFinite(input.danmakuOpacity)) {
    out.danmakuOpacity = Math.max(0.1, Math.min(1, input.danmakuOpacity));
  }
  if (Array.isArray(input.selectedKeys)) {
    out.selectedKeys = input.selectedKeys
      .filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200)
      .slice(0, 600);
  }
  if (Array.isArray(input.liveSelectedUrls)) {
    out.liveSelectedUrls = input.liveSelectedUrls
      .filter((u): u is string => typeof u === 'string' && u.length > 0 && u.length <= 1024)
      .slice(0, 200);
  }
  if (Array.isArray(input.customAPIs)) {
    out.customAPIs = input.customAPIs
      .filter((s): s is SourceConfig => Boolean(s && typeof s === 'object' && typeof (s as SourceConfig).key === 'string' && typeof (s as SourceConfig).url === 'string'))
      .slice(0, 600)
      .map((s) => ({
        key: String(s.key),
        name: String(s.name || s.key),
        url: String(s.url),
        ...(typeof s.detail === 'string' ? { detail: s.detail } : {}),
        ...(typeof s.isAdult === 'boolean' ? { isAdult: s.isAdult } : {}),
        ...(typeof s.isProtected === 'boolean' ? { isProtected: s.isProtected } : {}),
      }));
  }
  if (Array.isArray(input.subscriptions)) {
    out.subscriptions = input.subscriptions
      .filter((s): s is NonNullable<SharedServerSettings['subscriptions']>[number] => Boolean(s && typeof s === 'object' && typeof (s as { url?: unknown }).url === 'string'))
      .slice(0, 100)
      .map((s) => ({
        url: String(s.url),
        ...(typeof s.name === 'string' ? { name: s.name } : {}),
        ...(typeof s.enabled === 'boolean' ? { enabled: s.enabled } : {}),
        ...(typeof s.refreshDays === 'number' && Number.isFinite(s.refreshDays) ? { refreshDays: s.refreshDays } : {}),
      }));
  }
  if (Array.isArray(input.liveSubscriptions)) {
    out.liveSubscriptions = input.liveSubscriptions
      .filter((s): s is NonNullable<SharedServerSettings['liveSubscriptions']>[number] => Boolean(s && typeof s === 'object' && typeof (s as { url?: unknown }).url === 'string'))
      .slice(0, 200)
      .map((s) => ({
        url: String(s.url),
        ...(typeof s.name === 'string' ? { name: s.name } : {}),
        ...(typeof s.epg === 'string' ? { epg: s.epg } : {}),
        ...(typeof s.isProtected === 'boolean' ? { isProtected: s.isProtected } : {}),
        fromSubscriptions: Array.isArray(s.fromSubscriptions)
          ? s.fromSubscriptions.filter((u): u is string => typeof u === 'string').slice(0, 50)
          : [],
      }));
  }
  if (Array.isArray(input.doubanCategories)) {
    out.doubanCategories = input.doubanCategories
      .filter((c): c is DoubanCategory => Boolean(c && typeof c === 'object' && typeof (c as DoubanCategory).name === 'string'))
      .slice(0, 30);
  }

  return out;
}

export function readServerSettings(): SharedServerSettings | null {
  try {
    const stat = fs.statSync(SETTINGS_FILE);
    if (cachedSettings !== undefined && stat.mtimeMs === cachedMtimeMs) {
      return cachedSettings;
    }
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    cachedSettings = sanitizePatch(parsed);
    if (typeof (parsed as { updatedAt?: unknown })?.updatedAt === 'number') {
      cachedSettings.updatedAt = (parsed as { updatedAt: number }).updatedAt;
    }
    cachedMtimeMs = stat.mtimeMs;
    return cachedSettings;
  } catch {
    cachedSettings = null;
    cachedMtimeMs = -1;
    return null;
  }
}

export function getHideLanGuestSettings(): boolean {
  const saved = readServerSettings();
  if (saved && typeof saved.hideLanGuestSettings === 'boolean') {
    return saved.hideLanGuestSettings;
  }
  return true;
}

export function writeServerSettings(patch: unknown): SharedServerSettings {
  const clean = sanitizePatch(patch);
  const existing = readServerSettings() ?? {};
  const merged: SharedServerSettings = {
    ...existing,
    ...clean,
    updatedAt: Date.now(),
  };

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpFile = `${SETTINGS_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(tmpFile, SETTINGS_FILE);
  } catch {
    // Windows 偶发目标占用时回退覆盖写
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
  try {
    cachedMtimeMs = fs.statSync(SETTINGS_FILE).mtimeMs;
  } catch {
    cachedMtimeMs = -1;
  }
  cachedSettings = merged;
  return merged;
}
