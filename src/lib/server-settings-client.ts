'use client';

import { useAppStore } from './store';
import type { SourceConfig } from './types';
import type { DoubanCategory } from './douban-categories';

/**
 * 客户端 ↔ 服务端共享配置同步助手：
 * - 管理员在设置中心修改任意项后，自动防抖同步到服务端 data/server-settings.json；
 * - 局域网手机/平板/电视访问时，直接从 /api/status.serverSettings 恢复并覆盖本地默认项。
 */

export function extractSharedSettingsSnapshot(extra?: { hideLanGuestSettings?: boolean }): Record<string, unknown> {
  const s = useAppStore.getState();
  return {
    customAPIs: s.customAPIs,
    selectedKeys: s.selectedKeys,
    subscriptions: s.subscriptions.map((sub) => ({
      url: sub.url,
      ...(sub.name ? { name: sub.name } : {}),
      ...(typeof sub.enabled === 'boolean' ? { enabled: sub.enabled } : {}),
      ...(typeof sub.refreshDays === 'number' ? { refreshDays: sub.refreshDays } : {}),
    })),
    liveSubscriptions: s.liveSubscriptions.map((l) => ({
      url: l.url,
      ...(l.name ? { name: l.name } : {}),
      ...(l.epg ? { epg: l.epg } : {}),
      ...(l.isProtected ? { isProtected: true } : {}),
      fromSubscriptions: l.fromSubscriptions ?? [],
    })),
    liveSelectedUrls: s.liveSelectedUrls,
    yellowFilter: s.yellowFilter,
    adultSourcesEnabled: s.adultSourcesEnabled,
    adFilter: s.adFilter,
    doubanEnabled: s.doubanEnabled,
    recommendSource: s.recommendSource,
    recommendSourceTouched: s.recommendSourceTouched,
    doubanCategories: s.doubanCategories,
    autoplayNext: s.autoplayNext,
    volumeBoost: s.volumeBoost,
    miniProgressBar: s.miniProgressBar,
    proxyPlayback: s.proxyPlayback,
    miniPlayerAutoPlay: s.miniPlayerAutoPlay,
    autoSkipSegments: s.autoSkipSegments,
    imageProxyMode: s.imageProxyMode,
    imageProxyModeTouched: s.imageProxyModeTouched,
    customImageProxy: s.customImageProxy,
    coverAspect: s.coverAspect,
    danmakuEnabled: s.danmakuEnabled,
    danmakuOpacity: s.danmakuOpacity,
    ...(typeof extra?.hideLanGuestSettings === 'boolean'
      ? { hideLanGuestSettings: extra.hideLanGuestSettings }
      : {}),
  };
}

/** 将服务端下发的共享配置直接应用到本地 store（直写 setState，不触发回写） */
export function applyServerSettingsToStore(raw: Record<string, unknown> | null | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const patch: Record<string, unknown> = {};

  const boolKeys = [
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
  ] as const;

  for (const k of boolKeys) {
    if (typeof raw[k] === 'boolean') patch[k] = raw[k];
  }

  if (raw.recommendSource === 'douban' || raw.recommendSource === 'bangumi' || raw.recommendSource === 'hot-list') {
    patch.recommendSource = raw.recommendSource;
  }
  if (raw.imageProxyMode === 'direct' || raw.imageProxyMode === 'proxy' || raw.imageProxyMode === 'custom') {
    patch.imageProxyMode = raw.imageProxyMode;
  }
  if (typeof raw.customImageProxy === 'string') {
    patch.customImageProxy = raw.customImageProxy;
  }
  if (raw.coverAspect === 'poster' || raw.coverAspect === 'original') {
    patch.coverAspect = raw.coverAspect;
  }
  if (typeof raw.danmakuOpacity === 'number' && Number.isFinite(raw.danmakuOpacity)) {
    patch.danmakuOpacity = raw.danmakuOpacity;
  }
  if (Array.isArray(raw.customAPIs)) {
    patch.customAPIs = raw.customAPIs as SourceConfig[];
  }
  if (Array.isArray(raw.selectedKeys)) {
    patch.selectedKeys = raw.selectedKeys as string[];
  }
  if (Array.isArray(raw.liveSelectedUrls)) {
    patch.liveSelectedUrls = raw.liveSelectedUrls as string[];
  }
  if (Array.isArray(raw.subscriptions)) {
    const existing = useAppStore.getState().subscriptions;
    const byUrl = new Map(existing.map((e) => [e.url, e]));
    patch.subscriptions = (raw.subscriptions as Array<{ url: string; name?: string; enabled?: boolean; refreshDays?: number }>).map((sub) => ({
      ...(byUrl.get(sub.url) ?? {}),
      ...sub,
    }));
  }
  if (Array.isArray(raw.liveSubscriptions)) {
    const existing = useAppStore.getState().liveSubscriptions;
    const byUrl = new Map(existing.map((e) => [e.url, e]));
    patch.liveSubscriptions = (raw.liveSubscriptions as Array<{ url: string; name?: string; epg?: string; isProtected?: boolean; fromSubscriptions: string[] }>).map((l) => ({
      ...(byUrl.get(l.url) ?? {}),
      ...l,
    }));
  }
  if (Array.isArray(raw.doubanCategories)) {
    patch.doubanCategories = raw.doubanCategories as DoubanCategory[];
  }

  if (Object.keys(patch).length > 0) {
    useAppStore.setState(patch);
  }
}

let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let lastSentJson = '';

export async function pushServerSettings(extra?: { hideLanGuestSettings?: boolean }): Promise<boolean> {
  if (process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1') return false;
  const payload = extractSharedSettingsSnapshot(extra);
  const serialized = JSON.stringify(payload);
  if (!extra && serialized === lastSentJson) return true;
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: serialized,
    });
    if (res.ok) {
      lastSentJson = serialized;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function scheduleServerSettingsSync(delayMs = 600): void {
  if (process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1') return;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    void pushServerSettings();
  }, delayMs);
}

export function flushServerSettingsSync(): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  void pushServerSettings();
}
