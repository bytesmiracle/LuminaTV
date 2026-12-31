'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import {
  useAppStore,
  resolveSource,
  isSourceDisabled,
  isInDisabledSubscription,
  isAdultSourceConfig,
} from '@/lib/store';
import { db, onHistoryChanged, removeHistory, clearAllHistory, type HistoryEntry } from '@/lib/db';
import { cn, formatTime } from '@/lib/utils';
import type { DoubanItem, SourceConfig } from '@/lib/types';
import { SmartImage } from './smart-image';
import { DoubanCard } from './video-card';
import { Icon, type IconName } from './icon';
import { useInView } from './use-in-view';
import { DramaRecapCard } from './recap-view';
import { useWatchlistStore } from '@/lib/watchlist';
import { trySwitchVodMiniPlayer, useMiniPlayerStore } from '@/lib/mini-player';
import { tryOpenDesktopVodWindow } from '@/lib/desktop-window';
import type { DoubanCategory } from '@/lib/douban-categories';
import {
  columnsForHistoryWidth,
  columnsForPortalWidth,
  computeFullRowCount,
} from '@/lib/grid-fill';
import { sortFastVodSources } from '@/lib/latest-aggregate';
import {
  getPortalLatestSnapshot,
  setPortalLatestSnapshot,
  type PortalLatestSnapshot,
} from '@/lib/smart-cache';
import { ProxyHint } from './proxy-hint';
import { ErrorState } from './states';
import { useGridColumns } from './use-grid-columns';

interface PortalHomeProps {
  /** 点击任意影片卡片：触发全源搜索播放 */
  onPickTitle: (title: string) => void;
  /** 点击频道快捷入口或楼层「更多」：切到多维片库筛选 */
  onOpenDiscover: (category?: string, customCatId?: string) => void;
}

type VideoPlatform = '腾讯视频' | '爱奇艺' | '优酷' | '芒果TV' | '哔哩哔哩' | 'Netflix';

const VIDEO_PLATFORMS: Array<{ id: VideoPlatform; label: string }> = [
  { id: '腾讯视频', label: '腾讯视频' },
  { id: '爱奇艺', label: '爱奇艺' },
  { id: '优酷', label: '优酷' },
  { id: '芒果TV', label: '芒果TV' },
  { id: '哔哩哔哩', label: 'B站' },
  { id: 'Netflix', label: 'Netflix' },
];

const SIDEBAR_CHANNELS: Array<{
  label: string;
  category?: string;
  href?: string;
  icon: IconName;
  badge?: string;
}> = [
  { label: '精选首页', icon: 'home' },
  { label: '平台热播', category: '__platform__', icon: 'bolt', badge: '热榜' },
  { label: '最新入库', category: '__latest__', icon: 'bolt', badge: 'NEW' },
  ...(process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1' ? [] : [
    { label: '剧集速看', category: '__recap__', icon: 'clock' as IconName, badge: '全集' },
    { label: 'B站精选', category: '__bili__', icon: 'bolt' as IconName, badge: 'B站' },
    { label: 'YouTube', category: '__youtube__', icon: 'bolt' as IconName, badge: '订阅' },
  ]),
  { label: '电影解说', category: '__commentary__', icon: 'clock', badge: '速看' },
  { label: '热播电影', category: '电影', icon: 'search' },
  { label: '热门剧集', category: '电视剧', icon: 'filter' },
  { label: '动漫番剧', category: '动漫', icon: 'bolt' },
  { label: '热门综艺', category: '综艺', icon: 'clock' },
  { label: '纪录片', category: '纪录片', icon: 'alert' },
  { label: '体育频道', category: '体育', icon: 'bolt' },
  { label: '电视直播', href: '/live', icon: 'bolt', badge: 'LIVE' },
  { label: '音乐大厅', href: '/music', icon: 'bolt', badge: 'HiFi' },
  { label: '短剧大厅', href: '/shorts', icon: 'bolt', badge: '短剧' },
];

/**
 * 优酷 / 腾讯视频 / 爱奇艺风格横向全屏门户首页：
 * - 桌面端左侧常驻轻量频道导航栏 + 右侧 100% 全宽流式内容区
 * - 顶部全宽沉浸式 Hero 剧场（双层景深清晰背景 + 底部优酷风海报切换条）
 * - 继续观看 + 多频道全宽铺满推荐楼层
 */
export function PortalHome({ onPickTitle, onOpenDiscover }: PortalHomeProps) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const originalCover = useAppStore((s) => s.coverAspect === 'original');
  const doubanCategories = useAppStore((s) => s.doubanCategories);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const adultSourcesEnabled = useAppStore((s) => s.adultSourcesEnabled);

  // 响应式视口列数：确保首页各楼层卡片与骨架屏始终按整行铺满，不留末尾空位
  const portalCols = useGridColumns(columnsForPortalWidth, 8);
  const historyCols = useGridColumns(columnsForHistoryWidth, 8);

  // 继续观看历史（最多读取 16 条以适配不同屏宽的满行展示；监听历史删除/清空实时同步）
  const [recentHistory, setRecentHistory] = useState<HistoryEntry[]>([]);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  useEffect(() => {
    if (!confirmClearHistory) return;
    const t = window.setTimeout(() => setConfirmClearHistory(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirmClearHistory]);
  useEffect(() => {
    const loadHistory = () => {
      void db.history
        .orderBy('timestamp')
        .reverse()
        .limit(16)
        .toArray()
        .then(setRecentHistory)
        .catch(() => {});
    };
    loadHistory();
    return onHistoryChanged(loadHistory);
  }, []);

  const visibleHistory = useMemo(
    () => recentHistory.slice(0, computeFullRowCount(recentHistory.length, historyCols, 2)),
    [recentHistory, historyCols]
  );

  // 主力可用点播源（按健康状态与历史测速排序，避免慢源/死源拖慢「最新入库」和「影视解说」）
  const activeSources = useMemo(() => {
    const seen = new Set<string>();
    const eligible = selectedKeys
      .filter(
        (key) =>
          !isSourceDisabled({ sourceHealth }, key) &&
          !isInDisabledSubscription({ subscriptions }, key)
      )
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is SourceConfig => {
        if (!s || seen.has(s.key)) return false;
        if (yellowFilter && (s.isAdult || isAdultSourceConfig(s))) return false;
        if (!adultSourcesEnabled && isAdultSourceConfig(s)) return false;
        seen.add(s.key);
        return true;
      });
    return sortFastVodSources(eligible, sourceHealth);
  }, [selectedKeys, customAPIs, envSources, sourceHealth, subscriptions, yellowFilter, adultSourcesEnabled]);

  const sourceKeySig = activeSources
    .slice(0, 8)
    .map((s) => s.key)
    .join(',');

  // 本地持久化快照：页面刷新后 0ms 直接展示已加载的「最新入库」和「影视解说」，后台静默保鲜
  const [cachedLatest, setCachedLatest] = useState<(PortalLatestSnapshot & { needsBackgroundRefresh: boolean }) | null>(null);
  const [cachedCommentary, setCachedCommentary] = useState<(PortalLatestSnapshot & { needsBackgroundRefresh: boolean }) | null>(null);
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [bgWarmReady, setBgWarmReady] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      getPortalLatestSnapshot('latest', yellowFilter),
      getPortalLatestSnapshot('commentary', yellowFilter),
    ]).then(([latestSnap, commentarySnap]) => {
      if (!active) return;
      setCachedLatest(latestSnap);
      setCachedCommentary(commentarySnap);
      setSnapshotLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [yellowFilter]);

  useEffect(() => {
    // 避开首屏最前 500ms 图片/核心榜单并发高峰后，主动在后台拉取/保鲜「最新入库」与「影视解说」
    const t = window.setTimeout(() => setBgWarmReady(true), 500);
    return () => window.clearTimeout(t);
  }, []);

  // 折叠下方楼层按需懒加载：首屏只发 3 个核心请求（电影、剧集、平台热播），
  // 滚到对应楼层附近或短暂空闲后触发网络请求，显著降低首屏并发与代理压力。
  const { ref: latestRef, inView: latestInView } = useInView<HTMLDivElement>(true, 40);
  const { ref: recapRef, inView: recapInView } = useInView<HTMLDivElement>(true, 40);
  const { ref: commentaryRef, inView: commentaryInView } = useInView<HTMLDivElement>(true, 40);
  const { ref: animeRef, inView: animeInView } = useInView<HTMLDivElement>(true, 40);
  const { ref: varietyRef, inView: varietyInView } = useInView<HTMLDivElement>(true, 40);
  const { ref: sportsRef, inView: sportsInView } = useInView<HTMLDivElement>(true, 40);
  const { ref: topRatedRef, inView: topRatedInView } = useInView<HTMLDivElement>(true, 40);

  // 首屏核心数据并行拉取 + 长缓存
  const moviesQuery = useQuery({
    queryKey: ['portal-movies'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '电影', sort: 'U', range: '0,10', start: 0 }, signal),
    staleTime: 10 * 60_000,
  });

  const tvQuery = useQuery({
    queryKey: ['portal-tv'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '电视剧', sort: 'U', range: '0,10', start: 0 }, signal),
    staleTime: 10 * 60_000,
  });

  const animeQuery = useQuery({
    queryKey: ['portal-anime'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '动漫', sort: 'U', range: '0,10', start: 0 }, signal),
    enabled: animeInView,
    staleTime: 10 * 60_000,
  });

  const varietyQuery = useQuery({
    queryKey: ['portal-variety'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '综艺', sort: 'U', range: '0,10', start: 0 }, signal),
    enabled: varietyInView,
    staleTime: 10 * 60_000,
  });

  const sportsQuery = useQuery({
    queryKey: ['portal-sports'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '体育', sort: 'U', range: '0,10', start: 0 }, signal),
    enabled: sportsInView,
    staleTime: 10 * 60_000,
  });

  const topRatedQuery = useQuery({
    queryKey: ['portal-top-rated'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '电影', sort: 'S', range: '8,10', start: 0 }, signal),
    enabled: topRatedInView,
    staleTime: 10 * 60_000,
  });

  const latestTrigger = latestInView || bgWarmReady;
  const latestShouldRefresh =
    !cachedLatest ||
    Date.now() - cachedLatest.savedAt > 60_000 ||
    cachedLatest.sourceKeySig !== sourceKeySig;

  const latestQuery = useQuery({
    queryKey: ['portal-latest', sourceKeySig, yellowFilter],
    queryFn: async ({ signal }) => {
      const res = await api.latest(activeSources.slice(0, 8), 1, yellowFilter, signal, 'latest');
      if (res.items.length > 0) {
        void setPortalLatestSnapshot('latest', yellowFilter, res, sourceKeySig);
      }
      return res;
    },
    enabled: snapshotLoaded && activeSources.length > 0 && latestTrigger && latestShouldRefresh,
    staleTime: 3 * 60_000,
    placeholderData: (prev) => prev,
  });

  const allSourceKeySig = activeSources
    .slice(0, 12)
    .map((s) => s.key)
    .join(',');

  const recapTrigger = process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' && (recapInView || bgWarmReady);
  const recapQuery = useQuery({
    queryKey: ['portal-drama-recap', yellowFilter],
    queryFn: ({ signal }) =>
      api.recapList(
        { category: 'all', duration: '4', order: 'totalrank', page: 1, filterAdult: yellowFilter },
        signal
      ),
    enabled: recapTrigger,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  const recapDisplayItems = recapQuery.data?.items ?? [];

  const commentaryTrigger = commentaryInView || bgWarmReady;
  const commentaryShouldRefresh =
    !cachedCommentary ||
    Date.now() - cachedCommentary.savedAt > 60_000 ||
    cachedCommentary.sourceKeySig !== allSourceKeySig;

  const commentaryQuery = useQuery({
    queryKey: ['portal-commentary', allSourceKeySig, yellowFilter],
    queryFn: async ({ signal }) => {
      const res = await api.latest(activeSources.slice(0, 12), 1, yellowFilter, signal, 'commentary');
      if (res.items.length > 0) {
        void setPortalLatestSnapshot('commentary', yellowFilter, res, allSourceKeySig);
      }
      return res;
    },
    enabled: snapshotLoaded && activeSources.length > 0 && commentaryTrigger && commentaryShouldRefresh,
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });

  const latestDisplayItems = useMemo(() => {
    if (latestQuery.data?.items?.length) return latestQuery.data.items;
    return cachedLatest?.items ?? [];
  }, [latestQuery.data, cachedLatest]);

  const commentaryDisplayItems = useMemo(() => {
    if (commentaryQuery.data?.items?.length) return commentaryQuery.data.items;
    return cachedCommentary?.items ?? [];
  }, [commentaryQuery.data, cachedCommentary]);

  const [activePlatform, setActivePlatform] = useState<VideoPlatform>('腾讯视频');
  const [platformKind, setPlatformKind] = useState<'tv' | 'movie'>('tv');

  const platformHotQuery = useQuery({
    queryKey: ['portal-platform-hot', activePlatform, platformKind],
    queryFn: ({ signal }) =>
      api.platformHot({ platform: activePlatform, kind: platformKind, sort: 'U', start: 0, count: 24 }, signal),
    staleTime: 10 * 60_000,
  });

  // 顶部轮播：混合热播电影前 4 + 热播剧集前 4（优酷风底部单行 8 张海报条，绝不换行）
  const heroItems = useMemo(() => {
    const m = (moviesQuery.data?.items ?? []).slice(0, 4);
    const t = (tvQuery.data?.items ?? []).slice(0, 4);
    const merged: DoubanItem[] = [];
    const maxLen = Math.max(m.length, t.length);
    for (let i = 0; i < maxLen; i++) {
      if (m[i]) merged.push(m[i]);
      if (t[i]) merged.push(t[i]);
    }
    return merged.slice(0, 8);
  }, [moviesQuery.data, tvQuery.data]);

  return (
    <div className="w-full flex items-start">
      {/* 优酷风左侧常驻频道栏（xl 及以上屏幕显示） */}
      <aside
        aria-label="频道导航"
        className="hidden xl:flex flex-col gap-1 w-52 shrink-0 sticky top-14 h-[calc(100vh-3.5rem)] overflow-y-auto scrollbar-thin px-3 py-4 border-r border-line/60 bg-surface/35"
      >
        {SIDEBAR_CHANNELS.map((ch, idx) => {
          const isHome = idx === 0;
          const baseCls = cn(
            'flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors',
            isHome
              ? 'bg-accent/15 text-accent font-semibold'
              : 'text-muted hover:text-content hover:bg-hover/80'
          );

          if (ch.href) {
            return (
              <Link key={ch.label} href={ch.href} className={baseCls}>
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className="live-dot shrink-0" aria-hidden />
                  <span className="truncate">{ch.label}</span>
                </span>
                {ch.badge && (
                  <span className="shrink-0 whitespace-nowrap text-[11px] font-bold px-1.5 py-0.5 rounded bg-danger/15 text-danger">
                    {ch.badge}
                  </span>
                )}
              </Link>
            );
          }

          return (
            <button
              key={ch.label}
              type="button"
              onClick={() => (ch.category ? onOpenDiscover(ch.category) : window.scrollTo({ top: 0, behavior: 'smooth' }))}
              className={baseCls}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon name={ch.icon} className="w-4 h-4 shrink-0" />
                <span className="truncate">{ch.label}</span>
              </span>
              {ch.badge && (
                <span className="shrink-0 whitespace-nowrap text-[11px] font-bold px-1.5 py-0.5 rounded bg-accent/15 text-accent">
                  {ch.badge}
                </span>
              )}
            </button>
          );
        })}
        <div className="mt-auto pt-3 border-t border-line/60 space-y-1">
          {process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' && (
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-ytdlp'))}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium text-muted hover:text-content hover:bg-hover/80 transition-colors"
              title="粘贴抖音、小红书、B站、YouTube 等链接直接播放或无水印下载（按需 yt-dlp）"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon name="download" className="w-4 h-4 shrink-0 text-accent" />
                <span className="truncate">链接解析</span>
              </span>
              <span className="shrink-0 whitespace-nowrap text-[11px] font-bold px-1.5 py-0.5 rounded bg-chip text-faint">
                yt-dlp
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              useAppStore.getState().updateSettings({ tvMode: 'on' });
              window.dispatchEvent(new Event('lumina:tv-mode-change'));
            }}
            className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium text-muted hover:text-content hover:bg-hover/80 transition-colors"
            title="切换为客厅大屏遥控器界面（方向键 + OK 操作）"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Icon name="bolt" className="w-4 h-4 shrink-0 text-accent" />
              <span className="truncate">进入 TV 模式</span>
            </span>
            <span className="shrink-0 whitespace-nowrap text-[11px] font-bold px-1.5 py-0.5 rounded bg-accent/15 text-accent">
              TV
            </span>
          </button>
        </div>
      </aside>

      {/* 右侧全宽流式内容区 */}
      <div className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-4 space-y-9">
        <ProxyHint context="home" />

        {/* 1. 优酷风全宽大焦点剧场（带清晰背景与底部海报切换条） */}
        <HeroCarousel
          items={heroItems}
          loading={(moviesQuery.isLoading || tvQuery.isLoading) && heroItems.length === 0}
          onRetry={() => {
            void moviesQuery.refetch();
            void tvQuery.refetch();
          }}
          imageProxyMode={imageProxyMode}
          customImageProxy={customImageProxy}
          onPick={onPickTitle}
        />

        {/* 2. 中小屏快捷频道入口条（xl 以下替代左侧栏） */}
        <section aria-label="频道快捷入口" className="xl:hidden flex items-center gap-2 overflow-x-auto pb-1 scrollbar-thin">
          {SIDEBAR_CHANNELS.slice(1).map((ch) =>
            ch.href ? (
              <Link
                key={ch.label}
                href={ch.href}
                className="tap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-line hover:border-accent/50 text-xs font-medium text-content transition-colors"
              >
                {ch.href === '/live' && <span className="live-dot" aria-hidden />}
                {ch.label}
              </Link>
            ) : (
              <button
                key={ch.label}
                type="button"
                onClick={() => onOpenDiscover(ch.category)}
                className="tap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-line hover:border-accent/50 text-xs font-medium text-content transition-colors"
              >
                {ch.label}
              </button>
            )
          )}
        </section>

        {/* 3. 继续观看（有历史记录时自动展示） */}
        {recentHistory.length > 0 && (
          <section aria-label="继续观看">
            <div className="flex items-center justify-between mb-3.5 gap-2">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h2 className="text-lg font-bold text-content shrink-0">猜你在追 · 继续观看</h2>
                <span className="text-xs text-faint hidden sm:inline truncate">接着上次进度继续播放</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!confirmClearHistory) {
                    setConfirmClearHistory(true);
                    return;
                  }
                  setConfirmClearHistory(false);
                  void clearAllHistory();
                }}
                className={cn(
                  'tap shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition-colors',
                  confirmClearHistory
                    ? 'bg-danger text-white font-medium shadow-sm'
                    : 'text-faint hover:text-danger hover:bg-hover'
                )}
                title="清空全部观看历史与进度"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={1.8}
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
                <span>{confirmClearHistory ? '确认全部清除？' : '全部清除'}</span>
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8 gap-3.5">
              {visibleHistory.map((h) => {
                const progress =
                  h.duration && h.duration > 0 ? Math.min(100, Math.round((h.playbackPosition / h.duration) * 100)) : 0;
                const watchHref = `/watch?source=${encodeURIComponent(h.sourceKey)}&id=${encodeURIComponent(h.vodId)}&index=${h.episodeIndex}&title=${encodeURIComponent(h.title)}`;
                return (
                  <div key={h.id} className="group relative">
                    <Link
                      href={watchHref}
                      onClick={(e) => {
                        if (tryOpenDesktopVodWindow(watchHref, h.title)) {
                          e.preventDefault();
                          return;
                        }
                        const curVod = useMiniPlayerStore.getState().vod;
                        if (curVod && !curVod.mvId && !curVod.shortsId) {
                          e.preventDefault();
                          void trySwitchVodMiniPlayer({
                            sourceKey: h.sourceKey,
                            vodId: h.vodId,
                            title: h.title,
                            watchHref,
                            index: h.episodeIndex,
                            position: h.playbackPosition,
                          });
                        }
                      }}
                      className="card hover:border-accent/40 flex flex-col h-full"
                    >
                      <div className="relative aspect-[16/10] bg-chip overflow-hidden">
                        {h.pic ? (
                          <SmartImage
                            url={h.pic}
                            mode={imageProxyMode}
                            customProxy={customImageProxy}
                            alt={h.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-faint text-xs">
                            继续播放
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                        <span className="absolute bottom-1.5 left-2 right-2 text-xs text-white/90 truncate">
                          {h.totalEpisodes > 1 ? `第${h.episodeIndex + 1}集` : '正片'}
                          {h.playbackPosition > 0 ? ` · ${formatTime(h.playbackPosition)}` : ''}
                        </span>
                        <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                          <div className="h-full bg-accent" style={{ width: `${Math.max(progress, 8)}%` }} />
                        </div>
                      </div>
                      <div className="p-2.5">
                        <div className="text-xs font-medium text-content truncate group-hover:text-accent transition-colors">
                          {h.title}
                        </div>
                      </div>
                    </Link>
                    <button
                      type="button"
                      aria-label={`移除「${h.title}」的观看记录`}
                      title="删除此记录"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        void removeHistory(h.sourceKey, h.vodId);
                      }}
                      className="tap touch-reveal absolute top-1.5 right-1.5 z-10 w-7 h-7 sm:w-6 sm:h-6 rounded-full bg-black/65 hover:bg-danger text-white/90 hover:text-white flex items-center justify-center backdrop-blur-sm transition-[opacity,background-color,color] shadow-sm"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 3.5 各大视频平台热播榜（腾讯 / 爱奇艺 / 优酷 / 芒果TV / B站 / Netflix） */}
        <section aria-label="各大视频平台热播榜">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-3.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold text-content shrink-0">平台热播</h2>
              <div className="flex items-center gap-1 flex-wrap">
                {VIDEO_PLATFORMS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setActivePlatform(p.id)}
                    className={cn(
                      'tap px-2.5 py-1 rounded-lg text-xs font-medium transition-colors',
                      activePlatform === p.id
                        ? 'bg-accent text-on-accent shadow-sm'
                        : 'bg-chip text-muted hover:text-content hover:bg-hover'
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex rounded-lg border border-line bg-chip p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPlatformKind('tv')}
                  className={cn(
                    'tap px-2.5 py-0.5 rounded-md transition-colors',
                    platformKind === 'tv' ? 'bg-surface text-content font-semibold shadow-sm' : 'text-muted hover:text-content'
                  )}
                >
                  热播剧
                </button>
                <button
                  type="button"
                  onClick={() => setPlatformKind('movie')}
                  className={cn(
                    'tap px-2.5 py-0.5 rounded-md transition-colors',
                    platformKind === 'movie' ? 'bg-surface text-content font-semibold shadow-sm' : 'text-muted hover:text-content'
                  )}
                >
                  热播电影
                </button>
              </div>
              <button
                type="button"
                onClick={() => onOpenDiscover('__platform__')}
                className="tap text-xs text-muted hover:text-accent transition-colors inline-flex items-center gap-0.5"
              >
                更多 <span aria-hidden>›</span>
              </button>
            </div>
          </div>

          {platformHotQuery.isLoading ? (
            <RailSkeleton count={portalCols * 2} />
          ) : platformHotQuery.data?.items?.length ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
              {platformHotQuery.data.items
                .slice(0, computeFullRowCount(platformHotQuery.data.items.length, portalCols, 2))
                .map((item) => (
                  <DoubanCard key={`${activePlatform}-${platformKind}-${item.id}`} item={item} onClick={() => onPickTitle(item.title)} />
                ))}
            </div>
          ) : platformHotQuery.isError ? (
            <ErrorState message={`${activePlatform}热播榜加载失败`} onRetry={() => void platformHotQuery.refetch()} />
          ) : (
            <p className="text-xs text-faint py-4">
              {activePlatform} 暂无更多{platformKind === 'tv' ? '剧集' : '电影'}推荐，可切换其他平台或类型查看
            </p>
          )}
        </section>

        {/* 4. 楼层：最新入库（支持本地缓存秒开 + 后台静默更新） */}
        {activeSources.length > 0 && (
          <div ref={latestRef}>
            <section aria-label="最新入库">
              <RailHeader
                title="最新入库"
                subtitle={latestDisplayItems.length > 0 && latestQuery.isFetching ? '主力资源站刚刚更新 · 后台保鲜中' : '主力资源站刚刚更新'}
                onMore={() => onOpenDiscover('__latest__')}
              />
              {latestDisplayItems.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
                {latestDisplayItems
                  .slice(0, computeFullRowCount(latestDisplayItems.length, portalCols, 2))
                  .map((item) => (
                  <div
                    key={`${item.title}-${item.year}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => onPickTitle(item.title)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onPickTitle(item.title);
                      }
                    }}
                    className="card cursor-pointer hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <div className="relative aspect-[2/3] bg-chip">
                      {item.cover ? (
                        <SmartImage
                          url={item.cover}
                          mode={imageProxyMode}
                          customProxy={customImageProxy}
                          alt={item.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-faint text-xs">
                          暂无封面
                        </div>
                      )}
                      {item.sourceCount > 1 && (
                        <span className="absolute top-1.5 left-1.5 tag bg-accent/90 text-on-accent font-medium">
                          {item.sourceCount}源
                        </span>
                      )}
                      {item.remarks && (
                        <span className="absolute top-1.5 right-1.5 max-w-[75%] truncate tag bg-black/75 text-white font-medium">
                          {item.remarks}
                        </span>
                      )}
                    </div>
                    <div className="p-2">
                      <div className="text-xs font-medium text-content truncate" title={item.title}>
                        {item.title}
                      </div>
                      {(item.year || item.typeName) && (
                        <div className="text-xs text-faint truncate mt-0.5">
                          {[item.year, item.typeName].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : !latestTrigger || latestQuery.isLoading ? (
              <RailSkeleton count={portalCols * 2} />
            ) : latestQuery.isError ? (
              <ErrorState message="最新入库加载失败，片源可能暂时无响应" onRetry={() => void latestQuery.refetch()} />
            ) : null}
            </section>
          </div>
        )}

        {/* 4.4 楼层：剧集速看（免费免登录一口气看完热剧全集解说；安卓离线版无 /api/recap 接口自动隐藏） */}
        {process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' && (recapDisplayItems.length > 0 || !recapTrigger || recapQuery.isLoading || recapQuery.isError) && (
          <div ref={recapRef}>
            <section aria-label="剧集速看">
              <RailHeader
                title="剧集速看"
                subtitle="一口气看完热门剧集全集解说 · 免费免登录 · 点击直接秒播"
                onMore={() => onOpenDiscover('__recap__')}
              />
              {recapDisplayItems.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                  {recapDisplayItems.slice(0, 8).map((item) => (
                    <DramaRecapCard
                      key={item.bvid}
                      item={item}
                      imageProxyMode={imageProxyMode}
                      customImageProxy={customImageProxy}
                    />
                  ))}
                </div>
              ) : recapQuery.isError ? (
                <ErrorState message="剧集速看加载失败" onRetry={() => void recapQuery.refetch()} />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div key={i} className="card overflow-hidden animate-pulse">
                      <div className="aspect-video bg-chip" />
                      <div className="p-2.5 space-y-2">
                        <div className="h-3.5 bg-chip rounded w-5/6" />
                        <div className="h-3 bg-chip rounded w-1/2" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* 4.5 楼层：电影解说（支持本地缓存秒开 + 后台静默更新） */}
        {activeSources.length > 0 && (commentaryDisplayItems.length > 0 || !commentaryTrigger || commentaryQuery.isLoading || commentaryQuery.isError) && (
          <div ref={commentaryRef}>
            <section aria-label="电影解说">
              <RailHeader
                title="电影解说"
                subtitle={commentaryDisplayItems.length > 0 && commentaryQuery.isFetching ? '几分钟速看高分电影 · 后台保鲜中' : '几分钟速看高分电影 · 点击直接秒播'}
                onMore={() => onOpenDiscover('__commentary__')}
              />
              {commentaryDisplayItems.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
                {commentaryDisplayItems
                  .slice(0, computeFullRowCount(commentaryDisplayItems.length, portalCols, 2))
                  .map((item) => {
                  const watchHref = `/watch?source=${encodeURIComponent(item.sourceKey)}&id=${encodeURIComponent(item.vodId)}&index=0&title=${encodeURIComponent(item.title)}`;
                  return (
                    <Link
                      key={item.id}
                      href={watchHref}
                      onClick={(e) => {
                        if (tryOpenDesktopVodWindow(watchHref, item.title)) {
                          e.preventDefault();
                          return;
                        }
                        const curVod = useMiniPlayerStore.getState().vod;
                        if (curVod && !curVod.mvId && !curVod.shortsId) {
                          e.preventDefault();
                          void trySwitchVodMiniPlayer({
                            sourceKey: item.sourceKey,
                            vodId: item.vodId,
                            title: item.title,
                            watchHref,
                            index: 0,
                          });
                        }
                      }}
                      className="card cursor-pointer hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      <div className={cn('relative aspect-[2/3]', originalCover ? 'bg-black/45' : 'bg-chip')}>
                        {item.cover ? (
                          <SmartImage
                            url={item.cover}
                            mode={imageProxyMode}
                            customProxy={customImageProxy}
                            alt={item.title}
                            className={originalCover ? 'w-full h-full object-contain' : 'w-full h-full object-cover'}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-faint text-xs">
                            影视解说
                          </div>
                        )}
                        <span className="absolute top-1.5 left-1.5 tag bg-accent/90 text-on-accent font-medium">
                          解说
                        </span>
                        {item.remarks && (
                          <span className="absolute top-1.5 right-1.5 max-w-[65%] truncate tag bg-black/75 text-white font-medium">
                            {item.remarks}
                          </span>
                        )}
                      </div>
                      <div className="p-2">
                        <div className="text-xs font-medium text-content truncate" title={item.title}>
                          {item.title}
                        </div>
                        <div className="text-xs text-faint truncate mt-0.5">
                          {item.sourceName}
                          {item.year ? ` · ${item.year}` : ''}
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : !commentaryTrigger || commentaryQuery.isLoading ? (
              <RailSkeleton count={portalCols * 2} />
            ) : commentaryQuery.isError ? (
              <ErrorState message="电影解说加载失败，片源可能暂时无响应" onRetry={() => void commentaryQuery.refetch()} />
            ) : null}
            </section>
          </div>
        )}

        {/* 5. 楼层：热播电影 */}
        <DoubanRail
          title="热播电影"
          subtitle="近期院线与流媒体热门"
          items={moviesQuery.data?.items ?? []}
          cols={portalCols}
          loading={moviesQuery.isLoading}
          onRetry={moviesQuery.isError ? () => void moviesQuery.refetch() : undefined}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('电影')}
        />

        {/* 6. 楼层：热播剧集 */}
        <DoubanRail
          title="热播剧集"
          subtitle="国产剧 · 美剧 · 韩剧 · 日剧"
          items={tvQuery.data?.items ?? []}
          cols={portalCols}
          loading={tvQuery.isLoading}
          onRetry={tvQuery.isError ? () => void tvQuery.refetch() : undefined}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('电视剧')}
        />

        {/* 7. 楼层：热门动漫（滚动懒加载） */}
        <div ref={animeRef}>
          <DoubanRail
            title="热门动漫"
            subtitle="新番连载与经典动画"
            items={animeQuery.data?.items ?? []}
            cols={portalCols}
            loading={!animeInView || animeQuery.isLoading}
            onRetry={animeQuery.isError ? () => void animeQuery.refetch() : undefined}
            onPick={onPickTitle}
            onMore={() => onOpenDiscover('动漫')}
          />
        </div>

        {/* 8. 楼层：热门综艺（滚动懒加载） */}
        <div ref={varietyRef}>
          <DoubanRail
            title="热门综艺"
            subtitle="真人秀 · 脱口秀 · 晚会"
            items={varietyQuery.data?.items ?? []}
            cols={portalCols}
            loading={!varietyInView || varietyQuery.isLoading}
            onRetry={varietyQuery.isError ? () => void varietyQuery.refetch() : undefined}
            onPick={onPickTitle}
            onMore={() => onOpenDiscover('综艺')}
          />
        </div>

        {/* 8.5 楼层：体育精选（滚动懒加载） */}
        <div ref={sportsRef}>
          <DoubanRail
            title="体育精选"
            subtitle="体育题材影视 · 赛事纪录片 · 热血竞技"
            items={sportsQuery.data?.items ?? []}
            cols={portalCols}
            loading={!sportsInView || sportsQuery.isLoading}
            onRetry={sportsQuery.isError ? () => void sportsQuery.refetch() : undefined}
            onPick={onPickTitle}
            onMore={() => onOpenDiscover('体育')}
          />
        </div>

        {/* 9. 楼层：高分佳片（滚动懒加载） */}
        <div ref={topRatedRef}>
          <DoubanRail
            title="豆瓣高分佳片"
            subtitle="8.0 分以上口碑精选"
            items={topRatedQuery.data?.items ?? []}
            cols={portalCols}
            loading={!topRatedInView || topRatedQuery.isLoading}
            onRetry={topRatedQuery.isError ? () => void topRatedQuery.refetch() : undefined}
            onPick={onPickTitle}
            onMore={() => onOpenDiscover('电影')}
          />
        </div>

        {/* 10. 用户自建 / 保存的多维精选栏目（#993） */}
        {doubanCategories.map((cat) => (
          <CustomCategoryRail
            key={cat.id}
            cat={cat}
            cols={portalCols}
            onPick={onPickTitle}
            onMore={() => onOpenDiscover(cat.type === 'tv' ? '电视剧' : '电影', cat.id)}
          />
        ))}
      </div>
    </div>
  );
}

function CustomCategoryRail({
  cat,
  cols,
  onPick,
  onMore,
}: {
  cat: DoubanCategory;
  cols: number;
  onPick: (title: string) => void;
  onMore: () => void;
}) {
  const { ref, inView } = useInView<HTMLDivElement>(true);
  const hasDiscoverSpec = Boolean(cat.genres?.length || cat.countries || cat.yearRange || cat.sort || cat.scoreRange);
  const query = useQuery({
    queryKey: ['portal-custom-cat', cat.id, cat.type, cat.tag, cat.genres?.join(','), cat.countries, cat.yearRange, cat.sort, cat.scoreRange],
    queryFn: ({ signal }) =>
      hasDiscoverSpec
        ? api.doubanDiscover(
            {
              category: cat.type === 'tv' ? '电视剧' : '电影',
              genres: cat.genres?.join(',') || undefined,
              countries: cat.countries || undefined,
              yearRange: cat.yearRange || undefined,
              sort: cat.sort ?? 'U',
              range: cat.scoreRange ?? '0,10',
              start: 0,
            },
            signal
          )
        : api.douban(cat.type, cat.tag, 0, 24, signal),
    enabled: inView,
    staleTime: 8 * 60_000,
  });

  const subtitle = [cat.countries, ...(cat.genres ?? []), cat.yearRange ? cat.yearRange.replace(',', '-') : '']
    .filter(Boolean)
    .join(' · ') || `自定义栏目 · ${cat.tag}`;

  return (
    <div ref={ref}>
      <DoubanRail
        title={cat.name}
        subtitle={subtitle}
        items={query.data?.items ?? []}
        cols={cols}
        loading={!inView || query.isLoading}
        onRetry={query.isError ? () => void query.refetch() : undefined}
        onPick={onPick}
        onMore={onMore}
      />
    </div>
  );
}

interface HeroMediaInfo {
  stillUrl: string | null;
  trailerUrl: string | null;
  intro: string | null;
  genres: string[];
  year: string | null;
}

/**
 * 优酷风全宽大焦点剧场（三级自动降级）：
 * 1) 优先播放豆瓣免 Key 官方高清预告片缓存片段（支持一键静音/开声、自动循环）
 * 2) 预告片缓冲中或无预告片时，展示免 Key 拉取的 16:9 高清横版剧照
 * 3) 若均未拉取成功，平滑回退到双层海报景深舞台
 */
function HeroCarousel({
  items,
  loading,
  onRetry,
  imageProxyMode,
  customImageProxy,
  onPick,
}: {
  items: DoubanItem[];
  loading: boolean;
  /** 已结束加载但没有内容时的重试入口 */
  onRetry: () => void;
  imageProxyMode: 'direct' | 'proxy' | 'custom';
  customImageProxy: string;
  onPick: (title: string) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [tabHidden, setTabHidden] = useState(false);
  const [muted, setMuted] = useState(true);
  const [videoReadyId, setVideoReadyId] = useState<string | null>(null);
  const [videoFailedId, setVideoFailedId] = useState<string | null>(null);

  // 尊重系统「减弱动态效果」偏好 + 标签页切到后台时自动暂停预览与轮播，省电省流量
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setUserPaused(true);
    }
    const onVis = () => setTabHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const queryClient = useQueryClient();
  const currentIdx = items.length > 0 ? activeIndex % items.length : 0;
  const current = items[currentIdx];
  const isHeroSaved = useWatchlistStore((s) => Boolean(current && s.items.some((i) => i.title === current.title)));
  const toggleWatchlist = useWatchlistStore((s) => s.toggle);

  const fetchHeroMedia = async (item: DoubanItem, signal?: AbortSignal): Promise<HeroMediaInfo> => {
    const res = await fetch(
      `/api/hero-media?id=${encodeURIComponent(item.id)}&isTv=${item.isTv ? '1' : '0'}`,
      { signal }
    );
    if (!res.ok) return { stillUrl: null, trailerUrl: null, intro: null, genres: [], year: null };
    return (await res.json()) as HeroMediaInfo;
  };

  // 拉取当前焦点影片的高清横版剧照 + 官方预告片（免 Key）
  const mediaQuery = useQuery<HeroMediaInfo>({
    queryKey: ['hero-media', current?.id, current?.isTv],
    queryFn: ({ signal }) => fetchHeroMedia(current, signal),
    enabled: Boolean(current?.id),
    staleTime: 15 * 60_000,
    retry: 1,
  });

  // 仅预拉取紧邻的后 2 部焦点片，避免首屏一次性突发十几个豆瓣请求
  useEffect(() => {
    if (items.length <= 1) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let offset = 1; offset <= Math.min(2, items.length - 1); offset++) {
      const nextItem = items[(currentIdx + offset) % items.length];
      const t = setTimeout(() => {
        void queryClient.prefetchQuery({
          queryKey: ['hero-media', nextItem.id, nextItem.isTv],
          queryFn: ({ signal }) => fetchHeroMedia(nextItem, signal),
          staleTime: 15 * 60_000,
        });
      }, offset * 350);
      timers.push(t);
    }
    return () => timers.forEach(clearTimeout);
  }, [items, currentIdx, queryClient]);

  const media = mediaQuery.data;
  const isTv = typeof document !== 'undefined' && document.documentElement.dataset.tv === '1';
  // TV 大屏模式禁用首页背景 <video> 预告片自动播放与高频轮播，释放电视 GPU/解码器，大幅提升遥控流畅度
  const effectivePaused = userPaused || tabHidden || isTv;
  const isVideoReady = Boolean(
    !effectivePaused && current && videoReadyId === current.id && videoFailedId !== current.id
  );
  const trailerStreamUrl =
    !effectivePaused && media?.trailerUrl && current && videoFailedId !== current.id
      ? `/api/hero-media?stream=${encodeURIComponent(media.trailerUrl)}`
      : null;

  useEffect(() => {
    if (items.length <= 1 || paused || effectivePaused) return;
    // 正在播放预告片片段时延长自动轮播间隔至 14s，方便观看片段
    const intervalMs = isVideoReady ? 14000 : 6500;
    const timer = setInterval(() => {
      setActiveIndex((i) => (i + 1) % items.length);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [items.length, paused, effectivePaused, isVideoReady]);

  if (loading) {
    return (
      <div className="h-[380px] sm:h-[460px] lg:h-[520px] rounded-2xl bg-chip animate-pulse border border-line" />
    );
  }
  if (!current) {
    return (
      <div className="rounded-2xl border border-line bg-chip/60">
        <ErrorState message="推荐内容加载失败，请检查网络后重试。搜索和直播不受影响。" onRetry={onRetry} />
      </div>
    );
  }

  return (
    <section
      aria-label="精选焦点推荐"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative rounded-2xl overflow-hidden border border-line/70 bg-[#121016] shadow-2xl"
    >
      {/* ==================== 背景视觉层（预告片片段 → 高清横版剧照 → 双层海报回退） ==================== */}
      <div className="relative h-[380px] sm:h-[440px] lg:h-[510px] w-full overflow-hidden">
        {media?.stillUrl ? (
          /* 第 2 级：高清 16:9 横版剧照全幅铺满 */
          <div key={`still-${current.id}`} className="absolute inset-0 pointer-events-none">
            <SmartImage
              url={media.stillUrl}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={current.title}
              className="w-full h-full object-cover object-[center_28%] transition-transform duration-700"
            />
          </div>
        ) : (
          /* 第 3 级回退：未拉取到横版剧照时的双层海报景深舞台 */
          <>
            <div
              key={`ambient-${current.id}`}
              className="absolute inset-0 scale-125 blur-2xl opacity-80 saturate-150 brightness-75 pointer-events-none transition-all duration-700"
            >
              <SmartImage
                url={current.cover}
                mode={imageProxyMode}
                customProxy={customImageProxy}
                alt=""
                className="w-full h-full object-cover"
              />
            </div>
            <div
              key={`stage-${current.id}`}
              className="absolute inset-y-0 right-0 w-full sm:w-[72%] lg:w-[68%] pointer-events-none transition-opacity duration-500"
              style={{
                WebkitMaskImage:
                  'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.65) 18%, black 42%, black 92%, transparent 100%)',
                maskImage:
                  'linear-gradient(to right, transparent 0%, rgba(0,0,0,0.65) 18%, black 42%, black 92%, transparent 100%)',
              }}
            >
              <SmartImage
                url={current.cover}
                mode={imageProxyMode}
                customProxy={customImageProxy}
                alt={current.title}
                className="w-full h-full object-cover object-[center_22%]"
              />
            </div>
          </>
        )}

        {/* 第 1 级：官方高清预告片流式缓存片段（加载就绪后平滑淡入覆盖底图） */}
        {trailerStreamUrl && (
          <video
            key={`video-${current.id}`}
            src={trailerStreamUrl}
            autoPlay
            muted={muted}
            loop
            playsInline
            preload="metadata"
            onCanPlay={() => setVideoReadyId(current.id)}
            onError={() => setVideoFailedId(current.id)}
            className={cn(
              'absolute inset-0 w-full h-full object-cover pointer-events-none transition-opacity duration-700',
              isVideoReady ? 'opacity-100' : 'opacity-0'
            )}
          />
        )}

        {/* 仅对文字与底部海报条区域做轻量定向暗角，保留中右侧高清画面 */}
        <div className="absolute inset-0 bg-gradient-to-r from-[#0e0c12]/90 via-[#0e0c12]/42 to-transparent pointer-events-none" />
        <div className="absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#0e0c12] via-[#0e0c12]/72 to-transparent pointer-events-none" />

        {/* ==================== 左侧影片信息与主操作 ==================== */}
        <div className="relative z-10 h-full flex flex-col justify-between p-5 sm:p-8 lg:p-10 pb-28 sm:pb-32 lg:pb-36">
          <div className="my-auto max-w-xl space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-accent text-on-accent shadow-sm">
                {current.isTv ? '热播剧集' : '院线热播'}
              </span>
              {current.rating && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-500/25 text-amber-200 border border-amber-400/35 backdrop-blur-sm">
                  ★ 豆瓣 {current.rating}
                </span>
              )}
              {media?.year && (
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-white/15 text-white/90 backdrop-blur-sm">
                  {media.year}
                </span>
              )}
              {media?.genres?.map((g) => (
                <span
                  key={g}
                  className="hidden sm:inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-white/10 text-white/80 backdrop-blur-sm"
                >
                  {g}
                </span>
              ))}
              {isVideoReady && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/25 text-emerald-200 border border-emerald-400/35 backdrop-blur-sm">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  预告预览中
                </span>
              )}
            </div>

            <h2
              className="text-3xl sm:text-4xl lg:text-5xl font-extrabold text-white tracking-tight leading-tight drop-shadow-[0_4px_20px_rgba(0,0,0,0.65)] line-clamp-2"
              title={current.title}
            >
              {current.title}
            </h2>

            {media?.intro && (
              <p className="hidden sm:block text-xs sm:text-sm text-white/80 leading-relaxed line-clamp-2 drop-shadow max-w-lg">
                {media.intro}
              </p>
            )}

            <div className="flex items-center gap-2.5 pt-1 flex-wrap">
              <button
                type="button"
                onClick={() => onPick(current.title)}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl max-sm:min-h-11 bg-accent hover:bg-accent-hover text-on-accent text-sm font-bold shadow-lg shadow-black/30 transition-all hover:scale-[1.02] active:scale-[0.99]"
              >
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path d="M8 5v14l11-7z" />
                </svg>
                立即播放
              </button>
              <button
                type="button"
                onClick={() => setActiveIndex((i) => (i + 1) % items.length)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl max-sm:min-h-11 bg-white/15 hover:bg-white/25 text-white text-sm font-medium backdrop-blur-md border border-white/15 transition-colors"
              >
                换一部
              </button>
              <button
                type="button"
                onClick={() =>
                  toggleWatchlist({
                    title: current.title,
                    cover: current.cover,
                    rating: current.rating,
                    year: media?.year || undefined,
                  })
                }
                className={cn(
                  'inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl max-sm:min-h-11 text-xs font-medium backdrop-blur-md border transition-colors',
                  isHeroSaved
                    ? 'bg-amber-500/25 text-amber-200 border-amber-400/40'
                    : 'bg-black/40 hover:bg-black/60 text-white/90 border-white/15'
                )}
              >
                {isHeroSaved ? '★ 已收藏' : '☆ 收藏'}
              </button>
              <button
                type="button"
                onClick={() => setUserPaused((p) => !p)}
                aria-label={userPaused ? '恢复自动轮播与预览' : '暂停自动轮播与预览'}
                title={userPaused ? '恢复轮播与预览' : '暂停轮播与预览'}
                className="inline-flex items-center gap-1 px-3 py-2.5 rounded-xl max-sm:min-h-11 bg-black/40 hover:bg-black/60 text-white/85 text-xs font-medium backdrop-blur-md border border-white/15 transition-colors"
              >
                {userPaused ? '▶ 继续预览' : '⏸ 暂停'}
              </button>
              {isVideoReady && (
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? '开启预告片声音' : '静音预告片'}
                  title={muted ? '开启声音' : '静音'}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl max-sm:min-h-11 bg-black/40 hover:bg-black/60 text-white/90 text-xs font-medium backdrop-blur-md border border-white/15 transition-colors"
                >
                  {muted ? '🔇 开启声音' : '🔊 静音'}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ==================== 底部优酷风单行海报切换条（绝不换行） ==================== */}
        <div className="absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6 lg:px-8 pb-4">
          <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-2 sm:gap-2.5">
            {items.map((item, idx) => {
              const active = idx === currentIdx;
              const visibilityCls =
                idx === 4
                  ? 'hidden sm:block'
                  : idx === 5
                    ? 'hidden md:block'
                    : idx >= 6
                      ? 'hidden lg:block'
                      : '';
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onPick(item.title)}
                  className={cn(
                    'group relative rounded-xl overflow-hidden text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    visibilityCls,
                    active
                      ? 'ring-2 ring-accent scale-[1.04] shadow-xl shadow-black/60 z-10'
                      : 'opacity-80 hover:opacity-100 hover:scale-[1.02] ring-1 ring-white/15'
                  )}
                  title={`${item.title}${item.rating ? ` (${item.rating})` : ''}`}
                >
                  <div className="relative aspect-[16/10] lg:aspect-[16/10] bg-black/40">
                    <SmartImage
                      url={item.cover}
                      mode={imageProxyMode}
                      customProxy={customImageProxy}
                      alt={item.title}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                    {item.rating && (
                      <span className="absolute top-1 right-1 px-1 py-0.5 rounded text-[11px] font-bold bg-black/65 text-amber-300 tabular-nums">
                        {item.rating}
                      </span>
                    )}
                    <div className="absolute inset-x-1.5 bottom-1 text-xs font-semibold text-white truncate drop-shadow">
                      {item.title}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

function RailHeader({
  title,
  subtitle,
  onMore,
}: {
  title: string;
  subtitle?: string;
  onMore: () => void;
}) {
  return (
    <div className="flex items-center justify-between mb-3.5">
      <div className="flex items-baseline gap-2.5 min-w-0">
        <h2 className="text-lg font-bold text-content truncate">{title}</h2>
        {subtitle && <span className="text-xs text-faint hidden sm:inline truncate">{subtitle}</span>}
      </div>
      <button
        type="button"
        onClick={onMore}
        className="tap text-xs text-muted hover:text-accent transition-colors shrink-0 inline-flex items-center gap-0.5"
      >
        更多
        <span aria-hidden>›</span>
      </button>
    </div>
  );
}

function DoubanRail({
  title,
  subtitle,
  items,
  cols = 8,
  maxRows = 2,
  loading,
  onRetry,
  onPick,
  onMore,
}: {
  title: string;
  subtitle?: string;
  items: DoubanItem[];
  cols?: number;
  maxRows?: number;
  loading: boolean;
  /** 仅在加载失败时传入 */
  onRetry?: () => void;
  onPick: (title: string) => void;
  onMore: () => void;
}) {
  const visibleItems = items.slice(0, computeFullRowCount(items.length, cols, maxRows));
  return (
    <section aria-label={title}>
      <RailHeader title={title} subtitle={subtitle} onMore={onMore} />
      {loading ? (
        <RailSkeleton count={cols * maxRows} />
      ) : visibleItems.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
          {visibleItems.map((item) => (
            <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
          ))}
        </div>
      ) : onRetry ? (
        <ErrorState message={`${title}加载失败`} onRetry={onRetry} />
      ) : null}
    </section>
  );
}

function RailSkeleton({ count }: { count: number }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card">
          <div className="aspect-[2/3] bg-chip animate-pulse" />
          <div className="p-2">
            <div className="h-3.5 w-3/4 bg-chip rounded animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}
