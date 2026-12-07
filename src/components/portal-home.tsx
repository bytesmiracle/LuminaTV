'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import {
  useAppStore,
  resolveSource,
  isSourceDisabled,
  isInDisabledSubscription,
  isAdultSourceConfig,
} from '@/lib/store';
import { db, type HistoryEntry } from '@/lib/db';
import { cn, formatTime } from '@/lib/utils';
import type { DoubanItem, SourceConfig } from '@/lib/types';
import { SmartImage } from './smart-image';
import { DoubanCard } from './video-card';
import { Icon, type IconName } from './icon';

interface PortalHomeProps {
  /** 点击任意影片卡片：触发全源搜索播放 */
  onPickTitle: (title: string) => void;
  /** 点击频道快捷入口或楼层「更多」：切到多维片库筛选 */
  onOpenDiscover: (category?: string) => void;
}

const SIDEBAR_CHANNELS: Array<{
  label: string;
  category?: string;
  href?: string;
  icon: IconName;
  badge?: string;
}> = [
  { label: '精选首页', icon: 'home' },
  { label: '最新入库', category: '__latest__', icon: 'bolt', badge: 'NEW' },
  { label: '热播电影', category: '电影', icon: 'search' },
  { label: '热门剧集', category: '电视剧', icon: 'filter' },
  { label: '动漫番剧', category: '动漫', icon: 'bolt' },
  { label: '热门综艺', category: '综艺', icon: 'clock' },
  { label: '纪录片', category: '纪录片', icon: 'alert' },
  { label: '电视直播', href: '/live', icon: 'bolt', badge: 'LIVE' },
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
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const adultSourcesEnabled = useAppStore((s) => s.adultSourcesEnabled);

  // 继续观看历史（取最近 8 条，宽屏铺满一行）
  const [recentHistory, setRecentHistory] = useState<HistoryEntry[]>([]);
  useEffect(() => {
    void db.history
      .orderBy('timestamp')
      .reverse()
      .limit(8)
      .toArray()
      .then(setRecentHistory)
      .catch(() => {});
  }, []);

  // 主力可用点播源（用于「最新入库」楼层）
  const activeSources = useMemo(() => {
    const seen = new Set<string>();
    return selectedKeys
      .filter(
        (key) =>
          !isSourceDisabled({ sourceHealth }, key) &&
          !isInDisabledSubscription({ subscriptions }, key)
      )
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is SourceConfig => {
        if (!s || seen.has(s.key)) return false;
        if (yellowFilter && s.isAdult) return false;
        if (!adultSourcesEnabled && isAdultSourceConfig(s)) return false;
        seen.add(s.key);
        return true;
      });
  }, [selectedKeys, customAPIs, envSources, sourceHealth, subscriptions, yellowFilter, adultSourcesEnabled]);

  const sourceKeySig = activeSources
    .slice(0, 6)
    .map((s) => s.key)
    .join(',');

  // 各楼层数据并行拉取 + 长缓存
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
    staleTime: 10 * 60_000,
  });

  const varietyQuery = useQuery({
    queryKey: ['portal-variety'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '综艺', sort: 'U', range: '0,10', start: 0 }, signal),
    staleTime: 10 * 60_000,
  });

  const topRatedQuery = useQuery({
    queryKey: ['portal-top-rated'],
    queryFn: ({ signal }) => api.doubanDiscover({ category: '电影', sort: 'S', range: '8,10', start: 0 }, signal),
    staleTime: 10 * 60_000,
  });

  const latestQuery = useQuery({
    queryKey: ['portal-latest', sourceKeySig, yellowFilter],
    queryFn: ({ signal }) => api.latest(activeSources, 1, yellowFilter, signal),
    enabled: activeSources.length > 0,
    staleTime: 3 * 60_000,
  });

  // 顶部轮播：混合热播电影前 5 + 热播剧集前 5（优酷风底部横向 10 张海报条）
  const heroItems = useMemo(() => {
    const m = (moviesQuery.data?.items ?? []).slice(0, 5);
    const t = (tvQuery.data?.items ?? []).slice(0, 5);
    const merged: DoubanItem[] = [];
    const maxLen = Math.max(m.length, t.length);
    for (let i = 0; i < maxLen; i++) {
      if (m[i]) merged.push(m[i]);
      if (t[i]) merged.push(t[i]);
    }
    return merged.slice(0, 10);
  }, [moviesQuery.data, tvQuery.data]);

  return (
    <div className="w-full flex items-start">
      {/* 优酷风左侧常驻频道栏（xl 及以上屏幕显示） */}
      <aside
        aria-label="频道导航"
        className="hidden xl:flex flex-col gap-1 w-44 shrink-0 sticky top-14 h-[calc(100vh-3.5rem)] overflow-y-auto scrollbar-thin px-3 py-4 border-r border-line/60 bg-surface/35"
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
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-danger/15 text-danger">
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
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-accent/15 text-accent">
                  {ch.badge}
                </span>
              )}
            </button>
          );
        })}
      </aside>

      {/* 右侧全宽流式内容区 */}
      <div className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-4 space-y-9">
        {/* 1. 优酷风全宽大焦点剧场（带清晰背景与底部海报切换条） */}
        <HeroCarousel
          items={heroItems}
          loading={moviesQuery.isLoading && heroItems.length === 0}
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
                className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-line hover:border-accent/50 text-xs font-medium text-content transition-colors"
              >
                <span className="live-dot" aria-hidden />
                {ch.label}
              </Link>
            ) : (
              <button
                key={ch.label}
                type="button"
                onClick={() => onOpenDiscover(ch.category)}
                className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-card border border-line hover:border-accent/50 text-xs font-medium text-content transition-colors"
              >
                {ch.label}
              </button>
            )
          )}
        </section>

        {/* 3. 继续观看（有历史记录时自动展示） */}
        {recentHistory.length > 0 && (
          <section aria-label="继续观看">
            <div className="flex items-center justify-between mb-3.5">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-lg font-bold text-content">猜你在追 · 继续观看</h2>
                <span className="text-xs text-faint hidden sm:inline">接着上次进度继续播放</span>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8 gap-3.5">
              {recentHistory.map((h) => {
                const progress =
                  h.duration && h.duration > 0 ? Math.min(100, Math.round((h.playbackPosition / h.duration) * 100)) : 0;
                const watchHref = `/watch?source=${encodeURIComponent(h.sourceKey)}&id=${encodeURIComponent(h.vodId)}&ep=${h.episodeIndex}&t=${encodeURIComponent(h.title)}`;
                return (
                  <Link
                    key={h.id}
                    href={watchHref}
                    className="group card hover:border-accent/40 flex flex-col"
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
                      <span className="absolute bottom-1.5 left-2 right-2 text-[11px] text-white/90 truncate">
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
                );
              })}
            </div>
          </section>
        )}

        {/* 4. 楼层：最新入库（来自活跃点播源） */}
        {activeSources.length > 0 && (
          <section aria-label="最新入库">
            <RailHeader
              title="最新入库"
              subtitle="主力资源站刚刚更新"
              onMore={() => onOpenDiscover('__latest__')}
            />
            {latestQuery.isLoading ? (
              <RailSkeleton count={8} />
            ) : latestQuery.data?.items?.length ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
                {latestQuery.data.items.slice(0, 16).map((item) => (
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
                        <div className="text-[11px] text-faint truncate mt-0.5">
                          {[item.year, item.typeName].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        )}

        {/* 5. 楼层：热播电影 */}
        <DoubanRail
          title="热播电影"
          subtitle="近期院线与流媒体热门"
          items={(moviesQuery.data?.items ?? []).slice(0, 16)}
          loading={moviesQuery.isLoading}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('电影')}
        />

        {/* 6. 楼层：热播剧集 */}
        <DoubanRail
          title="热播剧集"
          subtitle="国产剧 · 美剧 · 韩剧 · 日剧"
          items={(tvQuery.data?.items ?? []).slice(0, 16)}
          loading={tvQuery.isLoading}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('电视剧')}
        />

        {/* 7. 楼层：热门动漫 */}
        <DoubanRail
          title="热门动漫"
          subtitle="新番连载与经典动画"
          items={(animeQuery.data?.items ?? []).slice(0, 16)}
          loading={animeQuery.isLoading}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('动漫')}
        />

        {/* 8. 楼层：热门综艺 */}
        <DoubanRail
          title="热门综艺"
          subtitle="真人秀 · 脱口秀 · 晚会"
          items={(varietyQuery.data?.items ?? []).slice(0, 16)}
          loading={varietyQuery.isLoading}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('综艺')}
        />

        {/* 9. 楼层：高分佳片 */}
        <DoubanRail
          title="豆瓣高分佳片"
          subtitle="8.0 分以上口碑精选"
          items={(topRatedQuery.data?.items ?? []).slice(0, 16)}
          loading={topRatedQuery.isLoading}
          onPick={onPickTitle}
          onMore={() => onOpenDiscover('电影')}
        />
      </div>
    </div>
  );
}

/** 优酷风全宽大焦点剧场：双层清晰背景 + 左侧片名与播放 CTA + 底部横向海报切换条 */
function HeroCarousel({
  items,
  loading,
  imageProxyMode,
  customImageProxy,
  onPick,
}: {
  items: DoubanItem[];
  loading: boolean;
  imageProxyMode: 'direct' | 'proxy' | 'custom';
  customImageProxy: string;
  onPick: (title: string) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (items.length <= 1 || paused) return;
    const timer = setInterval(() => {
      setActiveIndex((i) => (i + 1) % items.length);
    }, 6000);
    return () => clearInterval(timer);
  }, [items.length, paused]);

  if (loading || items.length === 0) {
    return (
      <div className="h-[380px] sm:h-[460px] lg:h-[520px] rounded-2xl bg-chip animate-pulse border border-line" />
    );
  }

  const currentIdx = activeIndex % items.length;
  const current = items[currentIdx];

  return (
    <section
      aria-label="精选焦点推荐"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative rounded-2xl overflow-hidden border border-line/70 bg-[#121016] shadow-2xl"
    >
      {/* ==================== 背景视觉层（彻底告别黑底空背景） ==================== */}
      <div className="relative h-[360px] sm:h-[420px] lg:h-[490px] w-full overflow-hidden">
        {/* 1) 全幅高饱和氛围底图（填满左右两侧，营造影院环境光） */}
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

        {/* 2) 中右侧清晰主视觉剧照/海报舞台（无模糊，左右羽化自然融进大背景） */}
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

        {/* 3) 仅对文字与底部海报条区域做轻量定向暗角，绝不遮死右侧清晰画面 */}
        <div className="absolute inset-0 bg-gradient-to-r from-[#0e0c12]/92 via-[#0e0c12]/48 to-transparent pointer-events-none" />
        <div className="absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#0e0c12] via-[#0e0c12]/75 to-transparent pointer-events-none" />

        {/* ==================== 左侧影片信息与主操作 ==================== */}
        <div className="relative z-10 h-full flex flex-col justify-between p-5 sm:p-8 lg:p-10 pb-28 sm:pb-36 lg:pb-40">
          <div className="my-auto max-w-xl space-y-3.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-accent text-on-accent shadow-sm">
                {current.isTv ? '热播剧集' : '院线热播'}
              </span>
              {current.rating && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/25 text-amber-200 border border-amber-400/35 backdrop-blur-sm">
                  ★ 豆瓣 {current.rating}
                </span>
              )}
              <span className="text-xs text-white/75 drop-shadow">
                TOP {currentIdx + 1} · 全网多源聚合秒播
              </span>
            </div>

            <h2
              className="text-3xl sm:text-4xl lg:text-5xl font-extrabold text-white tracking-tight leading-tight drop-shadow-[0_4px_20px_rgba(0,0,0,0.65)] line-clamp-2"
              title={current.title}
            >
              {current.title}
            </h2>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onPick(current.title)}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-on-accent text-sm font-bold shadow-lg shadow-black/30 transition-all hover:scale-[1.02] active:scale-[0.99]"
              >
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path d="M8 5v14l11-7z" />
                </svg>
                立即播放
              </button>
              <button
                type="button"
                onClick={() => setActiveIndex((i) => (i + 1) % items.length)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-sm font-medium backdrop-blur-md border border-white/15 transition-colors"
              >
                换一部
              </button>
            </div>
          </div>
        </div>

        {/* ==================== 底部优酷风横向海报切换条 ==================== */}
        <div className="absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6 lg:px-8 pb-4">
          <div className="grid grid-cols-5 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-2 sm:gap-2.5">
            {items.map((item, idx) => {
              const active = idx === currentIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onPick(item.title)}
                  className={cn(
                    'group relative rounded-xl overflow-hidden text-left transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    idx >= 5 && 'hidden sm:block',
                    idx >= 6 && 'hidden md:block',
                    idx >= 8 && 'hidden lg:block',
                    active
                      ? 'ring-2 ring-accent scale-[1.04] shadow-xl shadow-black/60 z-10'
                      : 'opacity-75 hover:opacity-100 hover:scale-[1.02] ring-1 ring-white/15'
                  )}
                  title={`${item.title}${item.rating ? ` (${item.rating})` : ''}`}
                >
                  <div className="relative aspect-[3/4] sm:aspect-[16/10] lg:aspect-[4/3] bg-black/40">
                    <SmartImage
                      url={item.cover}
                      mode={imageProxyMode}
                      customProxy={customImageProxy}
                      alt={item.title}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                    {item.rating && (
                      <span className="absolute top-1 right-1 px-1 py-0.5 rounded text-[9px] font-bold bg-black/65 text-amber-300 tabular-nums">
                        {item.rating}
                      </span>
                    )}
                    <div className="absolute inset-x-1.5 bottom-1 text-[11px] font-semibold text-white truncate drop-shadow">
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
        className="text-xs text-muted hover:text-accent transition-colors shrink-0 inline-flex items-center gap-0.5"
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
  loading,
  onPick,
  onMore,
}: {
  title: string;
  subtitle?: string;
  items: DoubanItem[];
  loading: boolean;
  onPick: (title: string) => void;
  onMore: () => void;
}) {
  return (
    <section aria-label={title}>
      <RailHeader title={title} subtitle={subtitle} onMore={onMore} />
      {loading ? (
        <RailSkeleton count={8} />
      ) : items.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 gap-3.5">
          {items.map((item) => (
            <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
          ))}
        </div>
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
