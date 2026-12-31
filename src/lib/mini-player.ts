'use client';

import { create } from 'zustand';
import { api } from './client-api';
import { resolveSource, useAppStore } from './store';

/** 小窗点「还原」时通知对应页面恢复播放 */
export const LIVE_RESTORE_EVENT = 'luminatv:live-restore-theater';
export const MV_RESTORE_EVENT = 'luminatv:mv-restore-theater';
export const SHORTS_RESTORE_EVENT = 'luminatv:shorts-restore-theater';

export type MiniPlayerMode = 'vod' | 'live';

export interface MiniPlayerSession {
  /** 点播或直播悬浮小窗 */
  mode: MiniPlayerMode;
  /** 返回完整播放页的路由地址 */
  watchHref: string;
  /** 视频/直播流地址 */
  url: string;
  /** 影片或频道标题 */
  title: string;
  /** 当前集标签或频道分类 */
  episodeLabel?: string;
  /** 可选自定义徽标文案（如 MV） */
  badgeLabel?: string;
  /** MV 专属还原标识 */
  mvId?: string;
  mvBr?: string;
  /** 短剧专属还原标识 */
  shortsId?: string;
  shortsEp?: number;
  /** 离开播放页时的精确播放位置（秒，直播为 0） */
  currentTime: number;
  /** 是否强制走服务端代理播放 */
  proxyPlayback?: boolean;
  /** 在已有悬浮小窗内主动切换新源/新片时立即播放，无需再点一次继续 */
  autoPlayOnSwitch?: boolean;
}

interface MiniPlayerState {
  vod: MiniPlayerSession | null;
  live: MiniPlayerSession | null;
  /** 当前置顶的小窗类型：操作（点击/拖动/缩放/新开）哪个就把哪个置顶覆盖另一个 */
  activeMode: MiniPlayerMode;
  openMiniPlayer: (session: MiniPlayerSession) => void;
  updateMiniTime: (mode: MiniPlayerMode, currentTime: number) => void;
  closeMiniPlayer: (mode: MiniPlayerMode) => void;
  bringToFront: (mode: MiniPlayerMode) => void;
}

export const useMiniPlayerStore = create<MiniPlayerState>((set) => ({
  vod: null,
  live: null,
  activeMode: 'vod',
  openMiniPlayer: (session) => {
    // TV 遥控大屏模式下严禁出现任何悬浮小窗（点播/直播/短剧/MV 全部单屏全屏播放）
    if (typeof document !== 'undefined' && document.documentElement.dataset.tv === '1') return;
    set({
      [session.mode]: session,
      activeMode: session.mode,
    });
  },
  updateMiniTime: (mode, currentTime) =>
    set((s) => {
      const target = s[mode];
      return target ? { [mode]: { ...target, currentTime } } : s;
    }),
  closeMiniPlayer: (mode) =>
    set((s) => ({
      [mode]: null,
      // 关闭置顶窗时把另一个还在的小窗切到前台
      activeMode: s.activeMode === mode ? (mode === 'vod' ? 'live' : 'vod') : s.activeMode,
    })),
  bringToFront: (mode) => set({ activeMode: mode }),
}));

/**
 * 若「点播」悬浮小窗正在播放（不含 MV 窗），直接拉取目标源详情并在小窗内切换播放，不跳转 /watch。
 * 返回 true 表示已接管切换；false 表示当前无点播悬浮小窗（应正常走页面跳转）。
 */
export async function trySwitchVodMiniPlayer(opts: {
  sourceKey: string;
  vodId: string;
  title: string;
  watchHref: string;
  index?: number;
  position?: number;
  sourceUrl?: string;
}): Promise<boolean> {
  const curVod = useMiniPlayerStore.getState().vod;
  if (!curVod || curVod.mvId || curVod.shortsId) return false;

  const appState = useAppStore.getState();
  const isBiliRecap = opts.sourceKey === 'recap_bili';
  const source = isBiliRecap ? undefined : resolveSource(appState, opts.sourceKey, { url: opts.sourceUrl });
  if (!isBiliRecap && !source) return false;

  try {
    const detail = isBiliRecap
      ? await api.recapDetail(opts.vodId)
      : await api.detail(opts.vodId, source!);
    const episodes = detail.episodes || [];
    const idx = Math.max(0, Math.min(opts.index ?? 0, Math.max(0, episodes.length - 1)));
    const url = episodes[idx];
    if (!url) return false;

    useMiniPlayerStore.getState().openMiniPlayer({
      mode: 'vod',
      watchHref: opts.watchHref,
      url,
      title: opts.title,
      episodeLabel: episodes.length > 1 ? `第${idx + 1}集` : undefined,
      currentTime: Math.max(0, opts.position || 0),
      proxyPlayback: appState.proxyPlayback,
      autoPlayOnSwitch: true,
    });
    return true;
  } catch {
    return false;
  }
}
