'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { ToastProvider } from './toast';
import { AuthProvider } from './auth';
import { IdlePrefetcher } from './idle-prefetcher';
import { ThemeProvider } from './theme';
import { DeferredMount } from './deferred-mount';
import { TvShell } from './tv-shell';
import { useAppStore, hydrateLiveProbeResults } from '@/lib/store';
import { api, STATUS_QUERY_KEY } from '@/lib/client-api';
import { applyEnvPresets } from '@/lib/subscription-sync';
import { isDesktopApp, isStandalonePopup } from '@/lib/desktop-window';
import { ADD_BATCH_EVENT, ADD_TASK_EVENT, SHOW_MANAGER_EVENT } from '@/lib/download-events';
import { useMiniPlayerStore } from '@/lib/mini-player';
import { useMusicStore } from '@/lib/music-store';

// 小窗带着 hls.js、音乐条带着解析脚本运行器：有内容要播时才下载
const GlobalMiniPlayer = dynamic(() => import('./global-mini-player').then((m) => m.GlobalMiniPlayer), { ssr: false });
const GlobalMusicBar = dynamic(() => import('./global-music-bar').then((m) => m.GlobalMusicBar), { ssr: false });

const DOWNLOAD_EVENTS = [ADD_TASK_EVENT, ADD_BATCH_EVENT, SHOW_MANAGER_EVENT] as const;
const YTDLP_EVENTS = ['lumina:open-ytdlp'] as const;
const loadDownloadManager = () => import('./download-manager').then((m) => m.GlobalDownloadManager);
const loadYtDlpModal = () => import('./ytdlp-modal').then((m) => m.YtDlpModal);

function GlobalPlayers() {
  const hasMini = useMiniPlayerStore((s) => Boolean(s.vod || s.live));
  const hasMusic = useMusicStore((s) => Boolean(s.currentTrack));
  // 桌面版主界面要随时接收独立音乐窗口的同步消息，始终挂载
  return (
    <>
      {hasMini && <GlobalMiniPlayer />}
      {(hasMusic || isDesktopApp()) && <GlobalMusicBar />}
    </>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [standaloneChecked, setStandaloneChecked] = useState(false);
  const [standaloneWin, setStandaloneWin] = useState(false);
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 60_000 },
        },
      })
  );

  useEffect(() => {
    setStandaloneWin(isStandalonePopup());
    setStandaloneChecked(true);
  }, [pathname]);

  const suppressGlobalChrome = !standaloneChecked || standaloneWin || pathname.startsWith('/player-pop');

  // store 配置了 skipHydration：等挂载后再读 localStorage，
  // 保证 hydration 阶段客户端与服务端渲染结果一致。
  useEffect(() => {
    // 先等持久化状态恢复，再拉服务端下发数据：
    // 避免 setEnvSources/setLiveEnvSources 的勾选合并发生在 rehydrate 之前被覆盖
    Promise.resolve(useAppStore.persist.rehydrate())
      .then(() => {
        // 测活缓存从 IndexedDB 恢复（并顺带搬迁旧 localStorage 快照里的存量），
        // 与下方 /api/status 拉取互不依赖，失败静默
        void hydrateLiveProbeResults();
        // 拉取部署者通过 DEFAULT_SOURCES / DEFAULT_LIVE_SOURCES 预置的源（失败时静默忽略）
        // 与 AuthProvider 共用同一 query key，/api/status 全站只发一次
        return queryClient.fetchQuery({ queryKey: STATUS_QUERY_KEY, queryFn: () => api.status() });
      })
      .then((d) => {
        // 预置数据（DEFAULT_SOURCES / DEFAULT_LIVE_SOURCES / DEFAULT_SUBSCRIPTIONS）
        // 预置订阅要经鉴权接口拉取，首屏这次可能发生在登录之前而 401 静默失败；
        // 登录成功后由 AuthProvider 再调一次 applyEnvPresets 补齐（函数幂等）
        if (d) return applyEnvPresets(d);
      })
      .catch(() => {});
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          {/* 全站常驻：下载事件监听（enqueueDownload）依赖它存在——
              挂在 Header 里会让 /watch 等不渲染 Header 的页面派发的事件凭空丢失 */}
          <DeferredMount events={DOWNLOAD_EVENTS} load={loadDownloadManager} idleMs={8000} />
          <DeferredMount events={YTDLP_EVENTS} load={loadYtDlpModal} />
          <AuthProvider>
            {!suppressGlobalChrome && <IdlePrefetcher />}
            {!suppressGlobalChrome && <GlobalPlayers />}
            {!suppressGlobalChrome && <TvShell />}
            {children}
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
