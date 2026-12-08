'use client';

import { create } from 'zustand';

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
  /** 离开播放页时的精确播放位置（秒，直播为 0） */
  currentTime: number;
  /** 是否强制走服务端代理播放 */
  proxyPlayback?: boolean;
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
  openMiniPlayer: (session) =>
    set({
      [session.mode]: session,
      activeMode: session.mode,
    }),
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
