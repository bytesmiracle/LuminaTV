'use client';

import type { MiniPlayerMode, MiniPlayerSession } from './mini-player';
import type { MusicTrack } from './music-providers';

export type PlayerPopupId = 'vod' | 'live' | 'shorts' | 'music';

export const MUSIC_SYNC_CHANNEL = 'lumina-music-sync-v1';
export const MINI_SYNC_CHANNEL = 'lumina-mini-sync-v1';
export const LIVE_POPUP_STORAGE_KEY = 'lumina-live-popup-v1';
export const SHORTS_POPUP_STORAGE_KEY = 'lumina-shorts-popup-v1';
export const MUSIC_HANDOFF_STORAGE_KEY = 'lumina-music-handoff-v1';
export const MINI_SESSION_STORAGE_PREFIX = 'lumina-mini-popup-v1:';

interface LuminaDesktopWindow extends Window {
  __luminaDesktop?: boolean;
  __luminaPopupId?: string;
  chrome?: {
    webview?: {
      postMessage?: (msg: string) => void;
    };
  };
}

function getWin(): LuminaDesktopWindow | undefined {
  return typeof window !== 'undefined' ? (window as LuminaDesktopWindow) : undefined;
}

function isTvDomActive(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.tv === '1';
}

/** 是否运行在 LuminaTV 原生桌面 WebView2 宿主中（TV 大屏模式下强制单屏全屏播放，不弹桌面多窗） */
export function isDesktopApp(): boolean {
  if (isTvDomActive()) return false;
  const w = getWin();
  return Boolean(w?.__luminaDesktop && typeof w.chrome?.webview?.postMessage === 'function');
}

/** 若当前页面位于独立弹出窗口内，返回其窗口 ID（vod / mini-vod / mini-live / music） */
export function getPopupWindowId(): string | undefined {
  return getWin()?.__luminaPopupId || undefined;
}

/** 是否为独立播放器窗口（原生独立窗或 URL 带 standalone=1 / 位于 /player-pop） */
export function isStandalonePopup(): boolean {
  const w = getWin();
  if (!w) return false;
  if (w.__luminaPopupId) return true;
  if (w.location.pathname.replace(/\/+$/, '') === '/player-pop') return true;
  try {
    return new URLSearchParams(w.location.search).get('standalone') === '1';
  } catch {
    return false;
  }
}

/** 为站内播放链接附加 standalone=1 标记（保持已有查询参数不重复） */
export function appendStandaloneParam(href: string): string {
  if (!href) return href;
  try {
    const u = new URL(href, 'http://localhost');
    u.searchParams.set('standalone', '1');
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return href.includes('?') ? `${href}&standalone=1` : `${href}?standalone=1`;
  }
}

function postDesktopMessage(payload: Record<string, unknown>): boolean {
  const w = getWin();
  const post = w?.chrome?.webview?.postMessage;
  if (!w?.__luminaDesktop || typeof post !== 'function') return false;
  try {
    post.call(w.chrome!.webview, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export interface OpenPlayerWindowOptions {
  id: PlayerPopupId;
  url: string;
  title?: string;
  width?: number;
  height?: number;
  topmost?: boolean;
}

/** 打开或复用独立 OS 播放器窗口（桌面端走原生独立 HWND；TV 模式下禁用，改走单屏全屏播放） */
export function openPlayerWindow(opts: OpenPlayerWindowOptions): boolean {
  if (isTvDomActive()) return false;
  if (
    postDesktopMessage({
      type: 'open_popup',
      id: opts.id,
      url: opts.url,
      title: opts.title ?? '光影 · LuminaTV',
      width: opts.width ?? 1140,
      height: opts.height ?? 680,
      topmost: Boolean(opts.topmost),
    })
  ) {
    return true;
  }
  const w = getWin();
  if (!w) return false;
  const width = opts.width ?? 1140;
  const height = opts.height ?? 680;
  const features = `popup=yes,width=${width},height=${height},resizable=yes,scrollbars=no`;
  const opened = w.open(opts.url, `lumina_pop_${opts.id}`, features);
  return Boolean(opened);
}

/** 动态调整独立播放器窗口尺寸与置顶状态（用于大窗↔置顶小窗、音乐条完整↔单行简洁切换） */
export function resizePlayerWindow(opts: {
  id?: string;
  width: number;
  height: number;
  topmost?: boolean;
  title?: string;
}): boolean {
  const id = opts.id || getPopupWindowId();
  if (!id) return false;
  return postDesktopMessage({
    type: 'resize_popup',
    id,
    width: opts.width,
    height: opts.height,
    ...(opts.topmost !== undefined ? { topmost: opts.topmost } : {}),
    ...(opts.title ? { title: opts.title } : {}),
  });
}

/** 关闭独立播放器窗口 */
export function closePlayerWindow(id?: string): void {
  const targetId = id || getPopupWindowId();
  if (targetId && postDesktopMessage({ type: 'close_popup', id: targetId })) {
    return;
  }
  const w = getWin();
  if (w && isStandalonePopup()) {
    try {
      w.close();
    } catch { /* 忽略 */ }
  }
}

/** 触发无头独立窗口原生拖拽（按住顶部/空白处拖动 OS 窗口） */
export function startNativePopupDrag(id?: string): boolean {
  const targetId = id || getPopupWindowId();
  if (!targetId) return false;
  return postDesktopMessage({ type: 'drag_popup', id: targetId });
}

export function minimizePlayerWindow(id?: string): boolean {
  const targetId = id || getPopupWindowId();
  if (!targetId) return false;
  return postDesktopMessage({ type: 'min_popup', id: targetId });
}

export function toggleMaximizePlayerWindow(id?: string): boolean {
  const targetId = id || getPopupWindowId();
  if (!targetId) return false;
  return postDesktopMessage({ type: 'toggle_max_popup', id: targetId });
}

/** 独立切换任意弹出窗口的置顶 / 取消置顶状态（大窗、摸鱼小窗、音乐条均支持） */
export function setPlayerWindowTopmost(topmost: boolean, id?: string): boolean {
  const targetId = id || getPopupWindowId();
  if (!targetId) return false;
  return postDesktopMessage({ type: 'set_topmost', id: targetId, topmost });
}

/** 若运行在桌面原生主界面，直接弹出/复用单例点播独立窗口并返回 true；网页版返回 false 走默认站内播放 */
export function tryOpenDesktopVodWindow(watchHref: string, title?: string): boolean {
  if (!isDesktopApp() || isStandalonePopup()) return false;
  return openPlayerWindow({
    id: 'vod',
    url: appendStandaloneParam(watchHref),
    title: title || '光影 · LuminaTV 播放器',
    width: 1180,
    height: 680,
    topmost: false,
  });
}

/** 唤起并聚焦主界面窗口（从独立播放器点击回到主界面/音乐大厅时使用） */
export function focusMainWindow(): void {
  postDesktopMessage({ type: 'focus_main' });
}

export interface MusicHandoffSnapshot {
  track: MusicTrack;
  queue: MusicTrack[];
  currentIndex: number;
  currentTime: number;
  playing: boolean;
  compactMode?: boolean;
  savedAt: number;
}

export function saveMusicHandoff(snapshot: MusicHandoffSnapshot): void {
  try {
    localStorage.setItem(MUSIC_HANDOFF_STORAGE_KEY, JSON.stringify(snapshot));
  } catch { /* 忽略 */ }
}

export function readMusicHandoff(): MusicHandoffSnapshot | null {
  try {
    const raw = localStorage.getItem(MUSIC_HANDOFF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MusicHandoffSnapshot;
    if (!parsed?.track) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveMiniPopupSession(session: MiniPlayerSession): void {
  try {
    localStorage.setItem(`${MINI_SESSION_STORAGE_PREFIX}${session.mode}`, JSON.stringify(session));
  } catch { /* 忽略 */ }
}

export function readMiniPopupSession(mode: MiniPlayerMode): MiniPlayerSession | null {
  try {
    const raw = localStorage.getItem(`${MINI_SESSION_STORAGE_PREFIX}${mode}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MiniPlayerSession;
    return parsed?.url ? parsed : null;
  } catch {
    return null;
  }
}

export function clearMiniPopupSession(mode: MiniPlayerMode): void {
  try {
    localStorage.removeItem(`${MINI_SESSION_STORAGE_PREFIX}${mode}`);
  } catch { /* 忽略 */ }
}
