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

interface PortalHomeProps {
  /** 点击任意影片卡片：触发全源搜索播放 */
  onPickTitle: (title: string) => void;
  /** 点击频道快捷入口或楼层「更多」：切到多维片库筛选 */
  onOpenDiscover: (category?: string) => void;
}

const QUICK_CHANNELS = [
  { label: '最新入库', category: '__latest__', desc: '刚出高清源' },
  { label: '电影片库', category: '电影', desc: '院线热映' },
  { label: '热门剧集', category: '电视剧', desc: '追剧热榜' },
  { label: '动漫番剧', category: '动漫', desc: '国漫日番' },
  { label: '热门综艺', category: '综艺', desc: '下饭必看' },
  { label: '纪录片', category: '纪录片', desc: '高分人文' },
];

/**
 * 优酷 / 腾讯视频 / 爱奇艺风格精选首页：
 * - 大焦点轮播 Banner（右侧悬停切换剧单）
 * - 快捷频道入口条
 * - 继续观看（有历史记录时自动展示）
 * - 多频道精选楼层（最新入库 / 热播电影 / 热播剧集 / 热门动漫 / 热门综艺 / 高分佳片）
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

  // 继续观看历史（取最近 6 条）
  const [recentHistory, setRecentHistory] = useState<HistoryEntry[]>([]);
  useEffect(() => {
    void db.history
      .orderBy('timestamp')
      .reverse()
      .limit(6)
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

  // 顶部轮播：混合热播电影前 4 + 热播剧集前 2
  const heroItems = useMemo(() => {
    const m = (moviesQuery.data?.items ?? []).slice(0, 4);
    const t = (tvQuery.data?.items ?? []).slice(0, 2);
    return [...m, ...t].slice(0, 6);
  }, [moviesQuery.data, tvQuery.data]);

  return (
    <div className="space-y-8">
      {/* 1. 大焦点轮播 Banner（爱奇艺 / 腾讯视频风） */}
      <HeroCarousel
        items={heroItems}
        loading={moviesQuery.isLoading && heroItems.length === 0}
        imageProxyMode={imageProxyMode}
        customImageProxy={customImageProxy}
        onPick={onPickTitle}
      />

      {/* 2. 频道快捷入口条 */}
      <section aria-label="频道快捷入口" className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        {QUICK_CHANNELS.map((ch) => (
          <button
            key={ch.category}
            type="button"
            onClick={() => onOpenDiscover(ch.category)}
            className="group flex flex-col items-start px-3.5 py-2.5 rounded-xl bg-surface-raised border border-line hover:border-accent/50 hover:bg-accent/5 transition-colors text-left"
          >
            <span className="text-sm font-semibold text-content group-hover:text-accent transition-colors">
              {ch.label}
            </span>
            <span className="text-[11px] text-faint mt-0.5">{ch.desc}</span>
          </button>
        ))}
        <Link
          href="/live"
          className="group flex flex-col items-start px-3.5 py-2.5 rounded-xl bg-surface-raised border border-line hover:border-accent/50 hover:bg-accent/5 transition-colors text-left"
        >
          <span className="text-sm font-semibold text-content group-hover:text-accent transition-colors inline-flex items-center gap-1.5">
            <span className="live-dot !w-2 !h-2" />
            电视直播
          </span>
          <span className="text-[11px] text-faint mt-0.5">央视卫视体育</span>
        </Link>
      </section>

      {/* 3. 继续观看（有观看记录时展示） */}
      {recentHistory.length > 0 && (
        <section aria-label="继续观看">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-semibold text-content">继续观看</h2>
            <span className="text-xs text-faint">点击卡片直接续播</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {recentHistory.map((item) => {
              const pct =
                item.duration > 0
                  ? Math.min(100, Math.round((item.playbackPosition / item.duration) * 100))
                  : 0;
              const sp = new URLSearchParams({
                source: item.sourceKey,
                id: item.vodId,
                title: item.title,
                index: String(item.episodeIndex),
              });
              if (item.sourceUrl) sp.set('sourceUrl', item.sourceUrl);
              return (
                <Link
                  key={item.id}
                  href={`/watch?${sp.toString()}`}
                  className="card group hover:border-accent/50 transition-colors"
                >
                  <div className="relative aspect-video bg-chip overflow-hidden">
                    {item.pic ? (
                      <SmartImage
                        url={item.pic}
                        mode={imageProxyMode}
                        customProxy={customImageProxy}
                        alt={item.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-faint">
                        继续观看
                      </div>
                    )}
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-black/50">
                      <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <div className="p-2">
                    <div className="text-xs font-medium text-content truncate" title={item.title}>
                      {item.title}
                    </div>
                    <div className="text-[11px] text-faint truncate mt-0.5">
                      第 {item.episodeIndex + 1} 集
                      {item.playbackPosition > 10 ? ` · ${formatTime(item.playbackPosition)}` : ''}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* 4. 楼层：最新入库（采集站实时更新，点开必有源） */}
      {activeSources.length > 0 && (
        <section aria-label="最新入库">
          <RailHeader
            title="最新入库"
            subtitle="采集站刚出高清片源 · 点开即播"
            onMore={() => onOpenDiscover('__latest__')}
          />
          {latestQuery.isLoading ? (
            <RailSkeleton />
          ) : (latestQuery.data?.items ?? []).length > 0 ? (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
              {(latestQuery.data?.items ?? []).slice(0, 16).map((item) => (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onPickTitle(item.title)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onPickTitle(item.title);
                    }
                  }}
                  className="card cursor-pointer hover:scale-[1.03] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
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
        items={(animeQuery.data?.items ?? []).slice(0, 8)}
        loading={animeQuery.isLoading}
        onPick={onPickTitle}
        onMore={() => onOpenDiscover('动漫')}
      />

      {/* 8. 楼层：热门综艺 */}
      <DoubanRail
        title="热门综艺"
        subtitle="真人秀 · 脱口秀 · 晚会"
        items={(varietyQuery.data?.items ?? []).slice(0, 8)}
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
  );
}

/** 爱奇艺 / 腾讯视频风格大焦点轮播 Banner */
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
      <div className="h-[260px] sm:h-[320px] rounded-2xl bg-chip animate-pulse border border-line" />
    );
  }

  const current = items[activeIndex % items.length];

  return (
    <section
      aria-label="精选焦点推荐"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="relative h-[260px] sm:h-[320px] md:h-[350px] rounded-2xl overflow-hidden border border-line bg-surface-raised shadow-lg"
    >
      {/* 氛围模糊背景 */}
      <div className="absolute inset-0 scale-110 blur-2xl opacity-45 pointer-events-none">
        <SmartImage
          url={current.cover}
          mode={imageProxyMode}
          customProxy={customImageProxy}
          alt=""
          className="w-full h-full object-cover"
        />
      </div>
      <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/60 to-black/75" />

      {/* 内容布局：左侧主海报+信息，右侧剧单切换列表 */}
      <div className="relative z-10 h-full flex items-center justify-between gap-6 p-5 sm:p-8">
        <div className="flex items-center gap-5 sm:gap-7 min-w-0 flex-1">
          <div
            role="button"
            tabIndex={0}
            onClick={() => onPick(current.title)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onPick(current.title);
              }
            }}
            className="hidden sm:block w-[140px] md:w-[175px] aspect-[2/3] shrink-0 rounded-xl overflow-hidden shadow-2xl border border-white/15 cursor-pointer hover:scale-[1.03] transition-transform"
          >
            <SmartImage
              url={current.cover}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={current.title}
              className="w-full h-full object-cover"
            />
          </div>

          <div className="min-w-0 space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-accent text-on-accent">
                {current.isTv ? '热播剧集' : '热播电影'}
              </span>
              {current.rating && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/20 text-amber-300 border border-amber-400/30">
                  ★ {current.rating}
                </span>
              )}
              <span className="text-xs text-white/60">全网多源聚合 · 一键秒播</span>
            </div>

            <h2
              className="text-2xl sm:text-3xl md:text-4xl font-bold text-white tracking-tight line-clamp-2"
              title={current.title}
            >
              {current.title}
            </h2>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onPick(current.title)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent hover:bg-accent-hover text-on-accent text-sm font-semibold shadow-lg transition-colors"
              >
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path d="M8 5v14l11-7z" />
                </svg>
                立即搜索播放
              </button>
            </div>
          </div>
        </div>

        {/* 右侧竖向剧单切换栏（桌面端显示，爱奇艺 / 腾讯风） */}
        <div className="hidden lg:flex flex-col justify-center gap-1 w-64 shrink-0 bg-black/45 backdrop-blur-md rounded-xl p-2 border border-white/10">
          {items.map((item, idx) => {
            const active = idx === activeIndex % items.length;
            return (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => onPick(item.title)}
                className={cn(
                  'w-full text-left px-3 py-2 rounded-lg transition-colors flex items-center justify-between gap-2',
                  active
                    ? 'bg-white/15 text-white font-semibold'
                    : 'text-white/70 hover:text-white hover:bg-white/10'
                )}
              >
                <span className="text-xs truncate">{item.title}</span>
                {item.rating && (
                  <span className={cn('text-[10px] shrink-0 tabular-nums', active ? 'text-amber-300' : 'text-white/50')}>
                    {item.rating}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 移动端底部圆点指示器 */}
      <div className="lg:hidden absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1.5">
        {items.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            aria-label={`切换到 ${item.title}`}
            onClick={() => setActiveIndex(idx)}
            className={cn(
              'h-1.5 rounded-full transition-all',
              idx === activeIndex % items.length ? 'w-5 bg-accent' : 'w-1.5 bg-white/40'
            )}
          />
        ))}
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
    <div className="flex items-baseline justify-between gap-2 mb-3">
      <div className="flex items-baseline gap-2.5 min-w-0">
        <h2 className="text-base sm:text-lg font-bold text-content shrink-0">{title}</h2>
        {subtitle && <span className="text-xs text-faint truncate hidden sm:inline">{subtitle}</span>}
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
        <RailSkeleton />
      ) : items.length === 0 ? null : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
          {items.map((item) => (
            <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
          ))}
        </div>
      )}
    </section>
  );
}

function RailSkeleton() {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="aspect-[2/3] rounded-lg bg-chip animate-pulse" />
      ))}
    </div>
  );
}
