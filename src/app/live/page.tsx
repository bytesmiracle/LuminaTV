'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { livePlaylistsPartialKey, livePlaylistsQuery, type LivePlaylistRow } from '@/lib/live-playlists';
import { copyToClipboard } from '@/lib/clipboard';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
// 播放器（artplayer + hls.js）按需加载：拆出独立 chunk，不占首屏 First Load JS
import dynamic from 'next/dynamic';
const LivePlayer = dynamic(() => import('@/components/live-player').then((m) => m.LivePlayer), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-black">
      <Spinner size="lg" />
    </div>
  ),
});
import type { LiveChannelItem } from '@/components/live-channel-list';
import { LivePortal } from '@/components/live-portal';
import { LiveEpgPanel } from '@/components/live-epg-panel';
import { resolveChannelLogoUrl } from '@/lib/live-region';
import { Spinner } from '@/components/states';
import { useAuth } from '@/components/auth';
import { LIVE_RESTORE_EVENT } from '@/lib/mini-player';
import {
  isDesktopApp,
  isStandalonePopup,
  LIVE_POPUP_STORAGE_KEY,
  openPlayerWindow,
} from '@/lib/desktop-window';
import { useMiniPlayerStore } from '@/lib/mini-player';
import { allLiveSources, useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import { SmartImage } from '@/components/smart-image';
import { Icon } from '@/components/icon';
import { useBodyScrollLock, useFocusTrap } from '@/components/use-focus-trap';
import { useTvMode } from '@/components/tv-shell';

const TV_LAST_LIVE_URL_KEY = 'lumina-tv-last-live-url';

/**
 * 直播页：全宽「国内 / 港澳台 / 海外国际 / 体育」频道大厅 + 点击任意频道弹出沉浸式剧场播放器。
 * 播放状态依然由 URL 驱动（?url=&name=&group=&tvgId=&epg=），保留深链、刷新保持、测活、收藏与键盘换台。
 */
export default function LivePage() {
  return (
    <Suspense>
      <LiveContent />
    </Suspense>
  );
}

function LiveContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const liveSelectedUrls = useAppStore((s) => s.liveSelectedUrls);
  const liveEnvSources = useAppStore((s) => s.liveEnvSources);
  const liveSubscriptions = useAppStore((s) => s.liveSubscriptions);
  const liveFavorites = useAppStore((s) => s.liveFavorites);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const volumeBoost = useAppStore((s) => s.volumeBoost);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const { checked, canView, openLogin } = useAuth();

  useEffect(() => {
    if (checked && !canView) openLogin();
  }, [checked, canView, openLogin]);

  const [copied, setCopied] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  const [quickZapList, setQuickZapList] = useState<LiveChannelItem[]>([]);
  const [theaterHidden, setTheaterHidden] = useState(false);
  const [tvOsdText, setTvOsdText] = useState('');
  const [tvDrawerOpen, setTvDrawerOpen] = useState(false);
  const tvOsdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvBackPressRef = useRef(0);
  const tvActive = useTvMode();
  const modalRef = useRef<HTMLDivElement>(null);
  const liveMiniSession = useMiniPlayerStore((s) => s.live);
  const isLiveMiniActive = Boolean(liveMiniSession);

  // 监听全局直播悬浮小窗点击「还原大窗」
  useEffect(() => {
    const onRestore = () => setTheaterHidden(false);
    window.addEventListener(LIVE_RESTORE_EVENT, onRestore);
    return () => window.removeEventListener(LIVE_RESTORE_EVENT, onRestore);
  }, []);

  /** 将当前直播转交全局跨页悬浮小窗（支持拖拽、缩放、切回首页/点播依然常驻） */
  const minimizeToGlobalFloat = useCallback(() => {
    const ch = currentChannelRef.current;
    if (!ch) return;
    setTheaterHidden(true);
    useMiniPlayerStore.getState().openMiniPlayer({
      mode: 'live',
      watchHref: `/live${window.location.search}`,
      url: ch.url,
      title: ch.name,
      episodeLabel: ch.group,
      currentTime: 0,
    });
  }, []);

  const filteredRef = useRef<LiveChannelItem[]>([]);
  const currentChannelRef = useRef<LiveChannelItem | undefined>(undefined);
  const lastChannelRef = useRef<LiveChannelItem | null>(null);

  const sources = useMemo(() => {
    const selected = new Set(liveSelectedUrls);
    return allLiveSources({ liveEnvSources, liveSubscriptions }).filter((s) => selected.has(s.url));
  }, [liveSelectedUrls, liveEnvSources, liveSubscriptions]);

  const queryClient = useQueryClient();
  const playlistsQuery = useQuery({
    ...livePlaylistsQuery(queryClient, sources, (url, signal) => api.livePlaylist(url, false, signal)),
    enabled: canView && sources.length > 0,
    staleTime: 10 * 60_000,
  });
  // 订阅很多时先显示已返回的频道，不等最慢的那个
  const { data: partialPlaylists } = useQuery<LivePlaylistRow<(typeof sources)[number]>[]>({
    queryKey: livePlaylistsPartialKey(sources),
    queryFn: skipToken,
  });
  const playlistRows = playlistsQuery.data ?? partialPlaylists;

  const { channels, failedCount } = useMemo(() => {
    const list: LiveChannelItem[] = [];
    const seen = new Set<string>();
    let failed = 0;
    for (const { source, result } of playlistRows ?? []) {
      if (result.status !== 'fulfilled') {
        failed++;
        continue;
      }
      for (const c of result.value.channels) {
        if (seen.has(c.url)) continue;
        seen.add(c.url);
        list.push({ ...c, epg: source.epg, sourceUrl: source.url });
      }
    }
    return { channels: list, failedCount: failed };
  }, [playlistRows]);

  const currentUrl = searchParams.get('url') || '';
  const currentChannel = useMemo(() => {
    const found = channels.find((c) => c.url === currentUrl);
    if (found) return found;
    if (!currentUrl) return undefined;
    return {
      id: searchParams.get('tvgId') || currentUrl,
      url: currentUrl,
      name: searchParams.get('name') || '未知频道',
      group: searchParams.get('group') || undefined,
      tvgId: searchParams.get('tvgId') || undefined,
      epg: searchParams.get('epg') || undefined,
    } as LiveChannelItem;
  }, [channels, currentUrl, searchParams]);

  useEffect(() => {
    setLogoFailed(false);
  }, [currentChannel?.url]);
  useEffect(() => {
    currentChannelRef.current = currentChannel;
  }, [currentChannel]);

  const selectChannel = useCallback(
    (c: LiveChannelItem) => {
      const cur = currentChannelRef.current;
      if (cur && cur.url !== c.url) lastChannelRef.current = cur;
      const sp = new URLSearchParams(window.location.search);
      sp.set('url', c.url);
      sp.set('name', c.name);
      if (c.group) sp.set('group', c.group);
      else sp.delete('group');
      if (c.tvgId) sp.set('tvgId', c.tvgId);
      else sp.delete('tvgId');
      if (c.epg) sp.set('epg', c.epg);
      else sp.delete('epg');
      const nextHref = `/live?${sp.toString()}`;
      useAppStore.getState().addLiveRecent({
        url: c.url,
        name: c.name,
        logo: c.logo,
        group: c.group,
        tvgId: c.tvgId,
        epg: c.epg,
        sourceUrl: c.sourceUrl,
      });
      // 桌面原生应用主界面：弹出独立无头直播大窗（支持大窗 ↔ 摸鱼小窗、置顶切换、关主界面不中断）
      if (isDesktopApp() && !isStandalonePopup()) {
        const payload = { channel: c, list: filteredRef.current };
        try {
          localStorage.setItem(LIVE_POPUP_STORAGE_KEY, JSON.stringify(payload));
        } catch { /* 忽略 */ }
        if (typeof BroadcastChannel !== 'undefined') {
          const ch = new BroadcastChannel('lumina-live-sync-v1');
          ch.postMessage({ type: 'select-live', payload });
          ch.close();
        }
        openPlayerWindow({
          id: 'live',
          url: '/player-pop?mode=live',
          title: c.name,
          width: 1100,
          height: 650,
          topmost: false,
        });
        return;
      }
      router.replace(nextHref, { scroll: false });
      // 若当前正处于直播悬浮小窗模式，换台直接更新直播小窗；否则打开居中大窗并收起直播小窗（不影响点播小窗）
      if (useMiniPlayerStore.getState().live) {
        setTheaterHidden(true);
        useMiniPlayerStore.getState().openMiniPlayer({
          mode: 'live',
          watchHref: nextHref,
          url: c.url,
          title: c.name,
          episodeLabel: c.group,
          currentTime: 0,
        });
      } else {
        setTheaterHidden(false);
        useMiniPlayerStore.getState().closeMiniPlayer('live');
      }
    },
    [router]
  );

  const closePlayer = useCallback(() => {
    setTheaterHidden(false);
    useMiniPlayerStore.getState().closeMiniPlayer('live');
    const sp = new URLSearchParams(window.location.search);
    sp.delete('url');
    sp.delete('name');
    sp.delete('group');
    sp.delete('tvgId');
    sp.delete('epg');
    const qs = sp.toString();
    router.replace(qs ? `/live?${qs}` : '/live', { scroll: false });
  }, [router]);

  const handleFilteredChange = useCallback((list: LiveChannelItem[]) => {
    filteredRef.current = list;
    setQuickZapList(list);
  }, []);

  const switchChannelByOffset = useCallback(
    (delta: 1 | -1) => {
      const list = filteredRef.current;
      if (list.length === 0) return;
      const nowUrl = new URLSearchParams(window.location.search).get('url') || '';
      const idx = list.findIndex((c) => c.url === nowUrl);
      const next =
        idx === -1 ? (delta === 1 ? 0 : list.length - 1) : (idx + delta + list.length) % list.length;
      selectChannel(list[next]);
    },
    [selectChannel]
  );

  const goPrevChannel = useCallback(() => switchChannelByOffset(-1), [switchChannelByOffset]);
  const goNextChannel = useCallback(() => switchChannelByOffset(1), [switchChannelByOffset]);

  const backToPrevChannel = useCallback(() => {
    const prev = lastChannelRef.current;
    if (!prev) return;
    lastChannelRef.current = null;
    selectChannel(prev);
  }, [selectChannel]);

  // TV 模式：记录最近观看频道并显示顶部频道 OSD（进入直播大厅不强制自动弹播放器，让用户遥控器选台后再全屏播放）
  useEffect(() => {
    if (!currentChannel?.url) return;
    try {
      localStorage.setItem(TV_LAST_LIVE_URL_KEY, currentChannel.url);
    } catch {
      /* 忽略存储受限 */
    }
    if (tvActive) {
      setTvOsdText(`${currentChannel.name}${currentChannel.group ? ` · ${currentChannel.group}` : ''}`);
      if (tvOsdTimerRef.current) clearTimeout(tvOsdTimerRef.current);
      tvOsdTimerRef.current = setTimeout(() => setTvOsdText(''), 3000);
    }
  }, [currentChannel?.url, currentChannel?.name, currentChannel?.group, tvActive]);

  useEffect(() => {
    return () => {
      if (tvOsdTimerRef.current) clearTimeout(tvOsdTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!tvDrawerOpen) return;
    const t = setTimeout(() => {
      const drawer = document.querySelector<HTMLElement>('[data-tv-live-drawer="1"]');
      const activeBtn =
        drawer?.querySelector<HTMLElement>('[data-tv-ch-active="1"]') ||
        drawer?.querySelector<HTMLElement>('button[data-tv-focus="1"]');
      activeBtn?.focus();
    }, 50);
    return () => clearTimeout(t);
  }, [tvDrawerOpen]);

  const handleTvLiveBack = useCallback(() => {
    if (tvDrawerOpen) {
      setTvDrawerOpen(false);
      return;
    }
    const now = Date.now();
    if (now - tvBackPressRef.current < 2500) {
      tvBackPressRef.current = 0;
      closePlayer();
    } else {
      tvBackPressRef.current = now;
      setTvOsdText('再按一次返回键退出直播');
      if (tvOsdTimerRef.current) clearTimeout(tvOsdTimerRef.current);
      tvOsdTimerRef.current = setTimeout(() => setTvOsdText(''), 2400);
    }
  }, [tvDrawerOpen, closePlayer]);

  // 仅在居中大窗模式下锁定背景滚动与焦点；转为全局悬浮小窗时释放背景自由浏览
  const showTheater = Boolean(currentChannel && !theaterHidden && !isLiveMiniActive);
  useBodyScrollLock(showTheater);
  useFocusTrap(showTheater, modalRef, {
    onEscape: tvActive ? handleTvLiveBack : minimizeToGlobalFloat,
  });

  // 弹窗打开时支持 ↑↓ 换台、Backspace 切回上一台；TV 模式走捕获阶段确保与空间导航零冲突
  useEffect(() => {
    if (!currentUrl) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      // 播放窗口之上还开着设置、登录等弹窗时，方向键归弹窗使用
      if (document.querySelector('[role="dialog"]:not([data-live-theater]), [role="alertdialog"]')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (tvActive && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        e.stopPropagation();
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else {
          void document.documentElement.requestFullscreen?.().catch(() => {});
        }
        return;
      }
      if (tvActive && e.key === 'Enter' && !target?.closest('[data-tv-live-drawer="1"], button')) {
        e.preventDefault();
        e.stopPropagation();
        setTvDrawerOpen((v) => !v);
        return;
      }
      if (tvActive && e.key === 'Escape' && tvDrawerOpen) {
        e.preventDefault();
        e.stopPropagation();
        setTvDrawerOpen(false);
        return;
      }
      if (tvDrawerOpen) return;
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (tvActive) e.stopPropagation();
        goPrevChannel();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (tvActive) e.stopPropagation();
        goNextChannel();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (tvActive) e.stopPropagation();
        backToPrevChannel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [currentUrl, goPrevChannel, goNextChannel, backToPrevChannel, tvActive, tvDrawerOpen]);

  // 弹窗内相邻频道速切条（取当前频道前后最多 12 个同分类频道）
  const adjacentChannels = useMemo(() => {
    if (!currentUrl || quickZapList.length <= 1) return [];
    const idx = quickZapList.findIndex((c) => c.url === currentUrl);
    if (idx === -1) return quickZapList.slice(0, 12);
    const start = Math.max(0, Math.min(idx - 4, quickZapList.length - 12));
    return quickZapList.slice(start, start + 12);
  }, [currentUrl, quickZapList]);

  if (!canView) {
    return (
      <div className="min-h-screen flex flex-col">
        <Header />
        <div className="flex-1 flex items-center justify-center px-4">
          {!checked ? (
            <div className="flex items-center gap-2 text-faint text-sm">
              <Spinner size="sm" />
              <span>正在验证访问权限…</span>
            </div>
          ) : (
            <div className="text-center max-w-sm space-y-3">
              <p className="text-sm text-muted">请先验证访问密码后继续观看直播</p>
              <button type="button" className="btn-primary btn-sm" onClick={openLogin}>
                立即登录
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const logo = currentChannel ? resolveChannelLogoUrl(currentChannel) : null;
  const isFavorite = currentChannel ? liveFavorites.includes(currentChannel.url) : false;

  return (
    <div className="min-h-screen flex flex-col">
      <Header showSearch />

      <main className="flex-1 w-full">
        <LivePortal
          channels={channels}
          currentUrl={liveMiniSession ? liveMiniSession.url : currentUrl}
          failedCount={failedCount}
          loading={playlistsQuery.isLoading}
          onSelect={selectChannel}
          onFilteredChange={handleFilteredChange}
        />
      </main>

      <SiteFooter />

      {/* ==================== 剧场大窗（点击外部或「小窗悬浮」转交全局跨页可拖拽可缩放悬浮小窗） ==================== */}
      {showTheater && currentChannel && (
        <div
          role="dialog"
          data-live-theater=""
          aria-modal="true"
          aria-label={`正在播放 ${currentChannel.name}`}
          className={cn(
            'fixed top-0 right-0 bottom-0 left-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md animate-fade-in',
            tvActive ? 'p-0' : 'p-2 sm:p-4 lg:p-6'
          )}
          onClick={(e) => {
            if (!tvActive && e.target === e.currentTarget) {
              minimizeToGlobalFloat();
            }
          }}
        >
          {tvActive && tvOsdText && (
            <div
              aria-live="polite"
              className="pointer-events-none fixed top-6 left-1/2 -translate-x-1/2 z-[60] px-5 py-2.5 rounded-2xl bg-black/80 border border-accent/60 text-white shadow-2xl backdrop-blur-md flex items-center gap-3"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-base font-bold">{tvOsdText}</span>
              <span className="text-xs text-white/70">↑↓ 换台 · OK 选台列表 · 返回退出</span>
            </div>
          )}
          {tvActive && tvDrawerOpen && (
            <div
              data-tv-live-drawer="1"
              className="fixed left-0 top-0 bottom-0 z-[65] w-80 bg-black/90 border-r border-white/15 backdrop-blur-md flex flex-col p-4"
            >
              <div className="flex items-center justify-between pb-3 mb-2 border-b border-white/10">
                <span className="text-base font-bold text-white">频道列表 ({quickZapList.length || channels.length})</span>
                <button
                  type="button"
                  data-tv-focus="1"
                  onClick={() => setTvDrawerOpen(false)}
                  className="px-2.5 py-1 rounded-lg bg-white/10 text-xs text-white"
                >
                  关闭
                </button>
              </div>
              <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
                {(quickZapList.length > 0 ? quickZapList : channels).slice(0, 120).map((ch) => {
                  const active = ch.url === currentChannel.url;
                  return (
                    <button
                      key={ch.url}
                      type="button"
                      data-tv-focus="1"
                      data-tv-ch-active={active ? '1' : undefined}
                      onClick={() => {
                        selectChannel(ch);
                        setTvDrawerOpen(false);
                      }}
                      className={cn(
                        'w-full text-left px-3 py-2.5 rounded-xl text-sm transition-colors flex items-center justify-between gap-2',
                        active
                          ? 'bg-accent text-on-accent font-semibold'
                          : 'bg-white/5 text-white/90 hover:bg-white/15'
                      )}
                    >
                      <span className="truncate">{ch.name}</span>
                      {ch.group && (
                        <span className={cn('text-xs shrink-0', active ? 'text-on-accent/80' : 'text-white/50')}>
                          {ch.group}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div
            ref={modalRef}
            className={cn(
              'w-full flex flex-col bg-surface shadow-2xl overflow-hidden overscroll-contain',
              tvActive
                ? 'h-full rounded-none border-0'
                : 'max-w-5xl max-h-[94vh] rounded-2xl border border-line/80'
            )}
          >
            {/* 弹窗顶部控制栏（TV 模式隐藏 PC 顶栏，改为纯全屏直播 + 顶部 OSD + OK 频道抽屉） */}
            {!tvActive && (
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-line bg-surface-raised">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 shrink-0 rounded-lg bg-chip flex items-center justify-center overflow-hidden border border-line/60">
                  {logo && !logoFailed ? (
                    <SmartImage
                      url={logo}
                      mode={imageProxyMode}
                      customProxy={customImageProxy}
                      alt=""
                      className="w-full h-full object-contain p-0.5"
                      onExhausted={() => setLogoFailed(true)}
                    />
                  ) : (
                    <span className="text-xs font-bold text-accent">{currentChannel.name.slice(0, 1)}</span>
                  )}
                </div>
                <span className="live-dot shrink-0" />
                <h1 className="text-sm sm:text-base font-bold text-content truncate">
                  {currentChannel.name}
                </h1>
                {currentChannel.group && (
                  <span className="hidden sm:inline-flex tag bg-chip text-faint shrink-0">
                    {currentChannel.group}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={goPrevChannel}
                  className="btn-ghost btn-sm text-xs"
                  title="上一台（↑）"
                >
                  上一台
                </button>
                <button
                  type="button"
                  onClick={goNextChannel}
                  className="btn-ghost btn-sm text-xs"
                  title="下一台（↓）"
                >
                  下一台
                </button>
                <button
                  type="button"
                  onClick={minimizeToGlobalFloat}
                  className="btn-ghost btn-sm text-xs"
                  title="缩小悬浮到右上角（切回首页/点播后依然保留，可拖拽缩放）"
                >
                  小窗悬浮
                </button>
                <button
                  type="button"
                  className={cn(
                    'rounded-lg p-2 transition-colors',
                    isFavorite ? 'text-amber-400 bg-amber-400/10' : 'text-muted hover:text-amber-400 hover:bg-hover'
                  )}
                  aria-label={isFavorite ? '取消收藏' : '收藏'}
                  title={isFavorite ? '取消收藏' : '收藏'}
                  onClick={() => useAppStore.getState().toggleLiveFavorite(currentChannel.url)}
                >
                  <svg
                    className="w-4 h-4"
                    fill={isFavorite ? 'currentColor' : 'none'}
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.196-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.783-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"
                    />
                  </svg>
                </button>
                <button
                  type="button"
                  className="hidden sm:inline-flex rounded-lg p-2 text-muted hover:text-accent hover:bg-hover transition-colors"
                  aria-label="复制播放地址"
                  title="复制播放地址"
                  onClick={async () => {
                    const ok = await copyToClipboard(currentChannel.url);
                    if (ok) {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }
                  }}
                >
                  {copied ? (
                    <span className="text-[11px] text-success">已复制</span>
                  ) : (
                    <Icon name="link" className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={closePlayer}
                  aria-label="关闭播放器"
                  title="停止播放并关闭"
                  className="rounded-lg p-2 text-muted hover:text-content hover:bg-hover transition-colors"
                >
                  <Icon name="close" className="w-4 h-4" />
                </button>
              </div>
            </div>
            )}

            {/* 16:9 剧场播放区 + 快速换台 + 可选节目单（TV 模式 100% 铺满全屏） */}
            <div className={cn(tvActive ? 'flex-1 min-h-0 flex flex-col bg-black' : 'overflow-y-auto scrollbar-thin')}>
              <div className={cn('w-full bg-black', tvActive ? 'flex-1 min-h-0' : 'aspect-video')}>
                <LivePlayer
                  url={currentChannel.url}
                  title={currentChannel.name}
                  onPrevChannel={goPrevChannel}
                  onNextChannel={goNextChannel}
                  volumeBoost={volumeBoost}
                />
              </div>

              {!tvActive && adjacentChannels.length > 0 && (
                <div className="px-3 sm:px-4 py-2.5 border-t border-line bg-surface-raised/80 flex items-center gap-1.5 overflow-x-auto scrollbar-thin">
                  <span className="text-xs text-faint shrink-0 mr-1">快速换台：</span>
                  {adjacentChannels.map((ch) => {
                    const isCur = ch.url === currentChannel.url;
                    return (
                      <button
                        key={ch.url}
                        type="button"
                        onClick={() => selectChannel(ch)}
                        className={cn(
                          'shrink-0 px-2.5 py-1 rounded-lg text-xs transition-colors',
                          isCur
                            ? 'bg-accent text-on-accent font-semibold'
                            : 'bg-chip text-muted hover:text-content hover:bg-hover'
                        )}
                      >
                        {ch.name}
                      </button>
                    );
                  })}
                </div>
              )}

              {!tvActive && currentChannel.epg && (
                <div className="p-3 sm:p-4 border-t border-line bg-surface">
                  <LiveEpgPanel
                    epgUrl={currentChannel.epg}
                    tvgId={currentChannel.tvgId}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
