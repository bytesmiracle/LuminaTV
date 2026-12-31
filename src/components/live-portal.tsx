'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { cn } from '@/lib/utils';
import { SmartImage } from './smart-image';
import { Dropdown } from './dropdown';
import { Icon } from './icon';
import { EmptyState } from './states';
import { LIVE_PROBE_TTL_MS, useAppStore } from '@/lib/store';
import {
  isSlowSource,
  matchesAlive,
  matchesKeyword,
  normalizeForSearch,
  sortChannels,
  type AliveFilter,
  type LiveSortMode,
} from '@/lib/live-channel-filter';
import {
  classifyChannel,
  REGION_SUBCATEGORY_ORDER,
  resolveChannelLogoUrl,
  type ClassifiedChannel,
  type LiveRegion,
} from '@/lib/live-region';
import { useLiveProbe, type ProbeResult } from './use-live-probe';
import type { LiveChannelItem } from './live-channel-list';
import { ProxyHint } from './proxy-hint';
import { useTvMode } from './tv-shell';

type LiveTab = LiveRegion | 'sports' | 'fav' | 'recent' | 'all';

const PAGE_SIZE = 84;
const SEARCH_DEBOUNCE_MS = 180;

function formatSpeed(kbps?: number): string | null {
  if (typeof kbps !== 'number' || !Number.isFinite(kbps) || kbps <= 0) return null;
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)}Mbps`;
  return `${Math.round(kbps)}kbps`;
}

function regionLabel(region: LiveRegion): string {
  if (region === 'domestic') return '国内';
  if (region === 'hmt') return '港澳台';
  return '海外';
}

interface LivePortalProps {
  channels: LiveChannelItem[];
  currentUrl: string;
  failedCount: number;
  loading: boolean;
  onSelect: (channel: LiveChannelItem) => void;
  onFilteredChange?: (list: LiveChannelItem[]) => void;
}

/**
 * 全宽电视直播大厅：
 * - 顶层按「国内 / 港澳台 / 海外国际 / 体育赛事 / 收藏 / 最近 / 全部」清晰分大区
 * - 二级采用归一化中文分类胶囊（彻底消除 iptv-org 几十条英文分号杂乱分组）
 * - 点击任意频道卡片弹出沉浸式剧场播放器观看
 */
export function LivePortal({
  channels,
  currentUrl,
  failedCount,
  loading,
  onSelect,
  onFilteredChange,
}: LivePortalProps) {
  const favorites = useAppStore((s) => s.liveFavorites);
  const recent = useAppStore((s) => s.liveRecent);
  const toggleFav = useAppStore((s) => s.toggleLiveFavorite);
  const clearRecent = useAppStore((s) => s.clearLiveRecent);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const tvActive = useTvMode();

  const { results: probeResults, progress, probe, cancel, clear, isProbing, hint } = useLiveProbe();
  const autoCancelledRef = useRef(false);

  // 预分类全部频道（仅在 channels 变化时计算一次）
  const classified = useMemo<ClassifiedChannel[]>(
    () => channels.map(classifyChannel),
    [channels]
  );

  // 各大区统计
  const counts = useMemo(() => {
    let domestic = 0;
    let hmt = 0;
    let international = 0;
    let sports = 0;
    for (const item of classified) {
      if (item.region === 'domestic') domestic++;
      else if (item.region === 'hmt') hmt++;
      else international++;
      if (item.isSports) sports++;
    }
    return {
      all: classified.length,
      domestic,
      hmt,
      international,
      sports,
      fav: favorites.length,
      recent: recent.length,
    };
  }, [classified, favorites.length, recent.length]);

  const router = useRouter();
  const searchParams = useSearchParams();
  const validTabs: LiveTab[] = ['domestic', 'hmt', 'international', 'sports', 'fav', 'recent', 'all'];
  const urlRegion = searchParams.get('region') as LiveTab | null;
  const initialTab: LiveTab = urlRegion && validTabs.includes(urlRegion) ? urlRegion : 'domestic';
  const initialSub = searchParams.get('sub') || '全部';

  const [tab, setTab] = useState<LiveTab>(initialTab);
  const [subCategory, setSubCategory] = useState<string>(initialSub);

  // 浏览器前进/后退或外部链接带 ?region=&sub= 跳转时同步内部状态
  useEffect(() => {
    const nextTab: LiveTab = urlRegion && validTabs.includes(urlRegion) ? urlRegion : 'domestic';
    const nextSub = searchParams.get('sub') || '全部';
    setTab((prev) => (prev === nextTab ? prev : nextTab));
    setSubCategory((prev) => (prev === nextSub ? prev : nextSub));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlRegion, searchParams]);
  const [rawKeyword, setRawKeyword] = useState('');
  const [keyword, setKeyword] = useState('');
  // 默认按「可用性优先（流畅绿点 + 低延迟置顶）」排序，减少点到慢源/死台的概率
  const [sortMode, setSortMode] = useState<LiveSortMode>('probe');
  const [aliveFilter, setAliveFilter] = useState<AliveFilter>('off');
  const [filtersOpen, setFiltersOpen] = useState(false);
  /** 手机上筛选区收起时，把正在生效的条件显示在按钮上 */
  const activeFilterLabel = [
    subCategory !== '全部' ? subCategory : '',
    aliveFilter === 'green' ? '绿点' : aliveFilter === 'ok' ? '可播' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [ffmpegInstalled, setFfmpegInstalled] = useState<boolean | null>(null);
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);
  const [ffmpegMsg, setFfmpegMsg] = useState('');

  // 非 Android 端检测本机是否已具备 ffmpeg 广电解码能力（未装时在顶部展示一键安装引导）
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1') return;
    let cancelled = false;
    fetch('/api/live/transcode?status=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { installed?: boolean } | null) => {
        if (!cancelled && d && typeof d.installed === 'boolean') {
          setFfmpegInstalled(d.installed);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleInstallFfmpeg = useCallback(async () => {
    if (installingFfmpeg) return;
    setInstallingFfmpeg(true);
    setFfmpegMsg('');
    try {
      const res = await fetch('/api/live/transcode', { method: 'POST' });
      const data = (await res.json()) as { installed?: boolean; error?: string };
      if (!res.ok || !data.installed) {
        throw new Error(data.error || '解码器安装失败');
      }
      setFfmpegInstalled(true);
      setFfmpegMsg('广电解码器安装成功，正在重新测活解锁频道...');
      clear();
      autoCancelledRef.current = false;
    } catch (err) {
      setFfmpegMsg(err instanceof Error ? err.message : '解码器安装失败');
    } finally {
      setInstallingFfmpeg(false);
    }
  }, [installingFfmpeg, clear]);

  // 按规范化台名索引同频道多条备用线路，支持点击时自动优选最快绿点线路
  const channelsByNormName = useMemo(() => {
    const map = new Map<string, LiveChannelItem[]>();
    for (const ch of channels) {
      const key = normalizeForSearch(ch.name);
      if (!key) continue;
      const arr = map.get(key);
      if (arr) arr.push(ch);
      else map.set(key, [ch]);
    }
    return map;
  }, [channels]);

  const handleSmartSelect = useCallback(
    (ch: LiveChannelItem) => {
      const key = normalizeForSearch(ch.name);
      const siblings = (key ? channelsByNormName.get(key) : undefined) ?? [ch];
      if (siblings.length <= 1) {
        onSelect(ch);
        return;
      }
      const curProbe = probeResults.get(ch.url);
      const curIsFastGreen =
        Boolean(curProbe?.ok && curProbe.level === 'segment' && !isSlowSource(curProbe)) &&
        (curProbe?.ms ?? 9999) < 800;
      if (curIsFastGreen) {
        onSelect(ch);
        return;
      }
      // 1) 同名线路中若已有已测通的流畅绿点线路，直接秒选延迟最低的那一条
      const greenSiblings = siblings
        .map((item) => ({ item, p: probeResults.get(item.url) }))
        .filter(({ p }) => Boolean(p?.ok && p.level === 'segment' && !isSlowSource(p)))
        .sort((a, b) => (a.p?.ms ?? 99999) - (b.p?.ms ?? 99999));
      if (greenSiblings.length > 0) {
        onSelect(greenSiblings[0].item);
        return;
      }
      // 2) 同名均未测出绿点时，并发快速竞速前 3 条线路（最多等 1.8s，不阻塞开播）
      const raceTargets = [ch, ...siblings.filter((s) => s.url !== ch.url)].slice(0, 3);
      const ctrl = new AbortController();
      const timeoutId = window.setTimeout(() => ctrl.abort(), 1800);
      fetch('/api/live/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: raceTargets.map((t) => t.url) }),
        signal: ctrl.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { results?: Array<ProbeResult & { url: string }> } | null) => {
          window.clearTimeout(timeoutId);
          const rows = data?.results ?? [];
          const best = rows
            .filter((r) => r.ok && !isSlowSource(r))
            .sort((a, b) => (a.ms ?? 99999) - (b.ms ?? 99999))[0];
          const picked = best ? raceTargets.find((t) => t.url === best.url) : undefined;
          onSelect(picked ?? ch);
        })
        .catch(() => {
          window.clearTimeout(timeoutId);
          onSelect(ch);
        });
    },
    [channelsByNormName, onSelect, probeResults]
  );

  // 将大区与二级分类同步到 URL（刷新不丢状态，且保留正在播放的 url 参数）
  const syncUrlParams = useCallback(
    (nextTab: LiveTab, nextSub: string) => {
      const sp = new URLSearchParams(window.location.search);
      if (nextTab === 'domestic') sp.delete('region');
      else sp.set('region', nextTab);
      if (nextSub === '全部') sp.delete('sub');
      else sp.set('sub', nextSub);
      const qs = sp.toString();
      router.replace(qs ? `/live?${qs}` : '/live', { scroll: false });
    },
    [router]
  );

  // 若国内频道为空而全部不为空，自动切到全部避免空屏
  useEffect(() => {
    if (!loading && tab === 'domestic' && counts.domestic === 0 && counts.all > 0) {
      setTab('all');
    }
  }, [loading, tab, counts.domestic, counts.all]);

  // 搜索防抖
  useEffect(() => {
    const t = setTimeout(() => setKeyword(rawKeyword), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [rawKeyword]);

  // 切大区时重置二级分类与分页并同步 URL
  const switchTab = (next: LiveTab) => {
    setTab(next);
    setSubCategory('全部');
    setVisibleCount(PAGE_SIZE);
    syncUrlParams(next, '全部');
  };

  const pickSubCategory = (nextSub: string) => {
    setSubCategory(nextSub);
    syncUrlParams(tab, nextSub);
  };

  // 当前大区下的原始频道集
  const tabItems = useMemo<ClassifiedChannel[]>(() => {
    if (tab === 'fav') {
      const byUrl = new Map(classified.map((c) => [c.channel.url, c]));
      return favorites
        .map((url) => byUrl.get(url))
        .filter((x): x is ClassifiedChannel => Boolean(x));
    }
    if (tab === 'recent') {
      const byUrl = new Map(classified.map((c) => [c.channel.url, c]));
      return recent.map(
        (r) =>
          byUrl.get(r.url) ??
          classifyChannel({
            id: r.tvgId || r.url,
            name: r.name,
            url: r.url,
            logo: r.logo,
            group: r.group,
            tvgId: r.tvgId,
            epg: r.epg,
            sourceUrl: r.sourceUrl,
          })
      );
    }
    if (tab === 'all') return classified;
    if (tab === 'sports') return classified.filter((c) => c.isSports);
    return classified.filter((c) => c.region === tab);
  }, [tab, classified, favorites, recent]);

  // 当前大区下的二级分类及其计数
  const subCategories = useMemo(() => {
    if (tab !== 'domestic' && tab !== 'hmt' && tab !== 'international') return [];
    const map = new Map<string, number>();
    for (const item of tabItems) {
      map.set(item.subCategory, (map.get(item.subCategory) ?? 0) + 1);
    }
    const order = REGION_SUBCATEGORY_ORDER[tab];
    const entries = [...map.entries()].sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    return entries.map(([name, count]) => ({ name, count }));
  }, [tab, tabItems]);

  // 当前视图中已测活统计
  const aliveStats = useMemo(() => {
    let green = 0;
    let playable = 0;
    for (const item of tabItems) {
      const r = probeResults.get(item.channel.url);
      if (!r?.ok) continue;
      playable++;
      if (r.level === 'segment' && !isSlowSource(r)) green++;
    }
    return { green, playable };
  }, [tabItems, probeResults]);

  // 二级分类 + 搜索 + 可用性 + 排序 最终列表
  const filteredItems = useMemo(() => {
    const normKw = normalizeForSearch(keyword);
    const matched = tabItems.filter((item) => {
      if (subCategory !== '全部' && item.subCategory !== subCategory) return false;
      if (
        normKw &&
        !matchesKeyword(item.channel, normKw) &&
        !normalizeForSearch(item.subCategory).includes(normKw)
      ) {
        return false;
      }
      if (!matchesAlive(probeResults.get(item.channel.url), aliveFilter)) return false;
      return true;
    });

    if (sortMode === 'default') return matched;
    const sortedChannels = sortChannels(
      matched.map((m) => m.channel),
      sortMode,
      { probeOf: (url) => probeResults.get(url) }
    );
    const byUrl = new Map(matched.map((m) => [m.channel.url, m]));
    return sortedChannels.map((c) => byUrl.get(c.url)!).filter(Boolean);
  }, [tabItems, subCategory, keyword, aliveFilter, sortMode, probeResults]);

  // 上报筛选结果供键盘换台与弹窗上下台使用
  useEffect(() => {
    onFilteredChange?.(filteredItems.map((m) => m.channel));
  }, [filteredItems, onFilteredChange]);

  // 条件变化时重置分页
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [subCategory, keyword, aliveFilter, sortMode]);

  // 进入直播页或切换分类/大区时，后台自动静默完成绿点测活（跳过 6 小时内已有结果的频道）
  useEffect(() => {
    if (loading || autoCancelledRef.current || isProbing || filteredItems.length === 0) return;
    const now = Date.now();
    const cached = useAppStore.getState().liveProbeResults;
    const targets = filteredItems
      .slice(0, 240)
      .map((m) => m.channel)
      .filter((ch) => {
        const prev = cached[ch.url];
        return !prev || now - prev.timestamp >= LIVE_PROBE_TTL_MS;
      });
    if (targets.length === 0) return;
    const timer = window.setTimeout(() => {
      void probe(targets, { silent: true });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [loading, isProbing, filteredItems, probe]);

  const favUrlSet = useMemo(() => new Set(favorites), [favorites]);

  const handleToggleFav = useCallback(
    (ch: LiveChannelItem) => {
      toggleFav(ch.url);
    },
    [toggleFav]
  );

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  );

  const regionTabs: Array<{ id: LiveTab; label: string; count: number; accent?: boolean }> = [
    { id: 'domestic', label: '🇨🇳 国内频道', count: counts.domestic },
    ...(counts.hmt > 0 ? [{ id: 'hmt' as LiveTab, label: '🇭🇰 港澳台', count: counts.hmt }] : []),
    { id: 'international', label: '🌍 海外国际', count: counts.international },
    { id: 'sports', label: '⚽ 体育赛事', count: counts.sports },
    { id: 'fav', label: '⭐ 我的收藏', count: counts.fav },
    { id: 'recent', label: '🕒 最近观看', count: counts.recent },
    { id: 'all', label: '全部频道', count: counts.all },
  ];

  const urlQuery = searchParams.get('q') || '';
  useEffect(() => {
    if (urlQuery) {
      setRawKeyword(urlQuery);
      setKeyword(urlQuery);
    }
  }, [urlQuery]);

  if (tvActive) {
    return (
      <div className="w-full px-6 py-6">
        <div className="flex items-center justify-between gap-4 mb-5">
          <div>
            <h1 className="text-2xl font-bold text-content">
              电视直播大厅{keyword ? ` · 搜索「${keyword}」` : ''}
            </h1>
            <p className="text-sm text-faint mt-0.5">方向键选台 · OK 全屏播放 · 播放中按 ↑↓ 直接换台</p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              data-tv-focus="1"
              onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-tv-search', { detail: { scope: 'live' } }))}
              className="px-4 py-2 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
            >
              遥控搜台
            </button>
            {keyword && (
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => {
                  setRawKeyword('');
                  setKeyword('');
                  router.replace('/live', { scroll: false });
                }}
                className="px-3.5 py-2 rounded-xl bg-chip text-muted text-sm"
              >
                清除搜索
              </button>
            )}
            {isProbing && progress && (
              <span className="text-xs px-3 py-1 rounded-full bg-accent/15 text-accent">
                后台测速中 {progress.done}/{progress.total}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-start gap-6">
          <div className="w-52 shrink-0 space-y-2">
            {regionTabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-tv-focus="1"
                  onClick={() => switchTab(t.id)}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 px-4 py-3 rounded-xl text-base font-medium transition-all text-left',
                    active
                      ? 'bg-accent text-on-accent shadow-lg font-semibold'
                      : 'bg-surface/80 border border-line/60 text-content/85 hover:bg-chip'
                  )}
                >
                  <span className="truncate">{t.label}</span>
                  <span className={cn('text-xs tabular-nums', active ? 'text-on-accent/80' : 'text-faint')}>
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 min-w-0 space-y-4">
            {subCategories.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-tv-focus="1"
                  onClick={() => pickSubCategory('全部')}
                  className={cn(
                    'px-3.5 py-1.5 rounded-xl text-sm font-medium',
                    subCategory === '全部'
                      ? 'bg-accent text-on-accent font-semibold'
                      : 'bg-chip text-muted hover:text-content'
                  )}
                >
                  全部 ({tabItems.length})
                </button>
                {subCategories.slice(0, 10).map((sc) => (
                  <button
                    key={sc.name}
                    type="button"
                    data-tv-focus="1"
                    onClick={() => pickSubCategory(sc.name)}
                    className={cn(
                      'px-3.5 py-1.5 rounded-xl text-sm font-medium',
                      subCategory === sc.name
                        ? 'bg-accent text-on-accent font-semibold'
                        : 'bg-chip text-muted hover:text-content'
                    )}
                  >
                    {sc.name}
                  </button>
                ))}
              </div>
            )}

            {loading && visibleItems.length === 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: 9 }).map((_, i) => (
                  <div key={i} className="h-24 rounded-2xl bg-chip animate-pulse" />
                ))}
              </div>
            ) : visibleItems.length === 0 ? (
              <EmptyState title="当前分组暂无频道" description="按方向键切换左侧其他频道大区" />
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                  {visibleItems.map((item) => {
                    const ch = item.channel;
                    const probeRes = probeResults.get(ch.url);
                    const speed = formatSpeed(probeRes?.kbps);
                    const logoUrl = resolveChannelLogoUrl(ch);
                    const dotColor = !probeRes
                      ? 'bg-faint/40'
                      : probeRes.ok
                        ? isSlowSource(probeRes)
                          ? 'bg-amber-400'
                          : 'bg-emerald-400'
                        : 'bg-rose-500/70';
                    const isCurrent = ch.url === currentUrl;
                    return (
                      <button
                        key={ch.url}
                        type="button"
                        data-tv-focus="1"
                        onClick={() => handleSmartSelect(ch)}
                        className={cn(
                          'card p-4 text-left flex items-center gap-3.5 transition-all',
                          isCurrent && 'border-accent bg-accent/10'
                        )}
                      >
                        <div className="w-12 h-12 rounded-xl bg-chip flex items-center justify-center shrink-0 border border-line/60 overflow-hidden">
                          {logoUrl ? (
                            <SmartImage
                              url={logoUrl}
                              mode={imageProxyMode}
                              customProxy={customImageProxy}
                              alt=""
                              className="w-full h-full object-contain p-1"
                            />
                          ) : (
                            <span className="text-base font-bold text-accent">{ch.name.slice(0, 2)}</span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-base font-semibold text-content truncate">{ch.name}</div>
                          <div className="flex items-center gap-2 mt-1 text-xs text-faint">
                            <span className={cn('w-2 h-2 rounded-full shrink-0', dotColor)} />
                            <span className="truncate">{item.subCategory || ch.group || regionLabel(item.region)}</span>
                            {speed && <span className="text-emerald-400 shrink-0 tabular-nums">{speed}</span>}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {visibleCount < filteredItems.length && (
                  <div className="pt-2 text-center">
                    <button
                      type="button"
                      data-tv-focus="1"
                      onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                      className="btn-ghost px-8 py-2.5 text-base"
                    >
                      加载更多频道 ({filteredItems.length - visibleCount})
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full px-4 sm:px-6 lg:px-8 py-5 space-y-5">
      {/* ==================== 顶部大区切换 + 搜索与测速工具条 ==================== */}
      <section className="rounded-2xl border border-line bg-surface/80 backdrop-blur p-4 space-y-3.5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* 左侧：国内 / 港澳台 / 海外 / 体育 / 收藏 / 最近 */}
          <div className="flex items-center gap-1.5 max-sm:overflow-x-auto max-sm:pb-1.5 scrollbar-thin sm:flex-wrap">
            {regionTabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => switchTab(t.id)}
                  className={cn(
                    'tap shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors',
                    active
                      ? 'bg-accent text-on-accent shadow-sm'
                      : 'bg-chip/80 text-muted hover:text-content hover:bg-hover'
                  )}
                >
                  <span>{t.label}</span>
                  <span
                    className={cn(
                      'text-xs tabular-nums px-1.5 py-0.5 rounded-full',
                      active ? 'bg-black/15 text-on-accent' : 'bg-surface/80 text-faint'
                    )}
                  >
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* 右侧：搜索 + 排序 */}
          <div className="flex items-center gap-2 shrink-0 max-sm:flex-wrap">
            <div className="relative flex-1 min-w-0 sm:w-64">
              <Icon
                name="search"
                className="w-4 h-4 text-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                type="text"
                value={rawKeyword}
                onChange={(e) => setRawKeyword(e.target.value)}
                placeholder="搜索频道名，如 CCTV5、卫视..."
                aria-label="搜索直播频道"
                className="input w-full h-9 max-sm:h-11 pl-9 pr-8 text-xs"
              />
              {rawKeyword && (
                <button
                  type="button"
                  onClick={() => {
                    setRawKeyword('');
                    setKeyword('');
                  }}
                  aria-label="清空搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-content p-1"
                >
                  <Icon name="close" className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {/* 手机：分类、排序、测活收进「筛选」，让频道列表出现在首屏 */}
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              aria-controls="live-filters"
              className={cn('tap sm:hidden btn-ghost text-xs max-w-[45%]', activeFilterLabel && '!text-accent')}
            >
              <Icon name="filter" className="w-4 h-4 shrink-0" />
              <span className="truncate">{activeFilterLabel || '筛选'}</span>
            </button>
            <div className={cn(!filtersOpen && 'max-sm:hidden')}>
              <Dropdown
                value={sortMode}
                onChange={(v) => setSortMode(v as LiveSortMode)}
                options={[
                  { value: 'default', label: '默认排序' },
                  { value: 'probe', label: '可播/最快优先' },
                  { value: 'name', label: '按名称' },
                ]}
                ariaLabel="频道排序"
              />
            </div>
          </div>
        </div>

        {/* 二级中文分类胶囊 + 测活/筛选工具栏 */}
        <div
          id="live-filters"
          className={cn(
            'flex flex-col md:flex-row md:items-center justify-between gap-2.5 pt-2.5 border-t border-line/60',
            !filtersOpen && 'max-sm:hidden'
          )}
        >
          {/* 二级分类 */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {subCategories.length > 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => pickSubCategory('全部')}
                  className={cn(
                    'tap px-2.5 py-1 rounded-lg text-xs font-medium transition-colors',
                    subCategory === '全部'
                      ? 'bg-accent/15 text-accent border border-accent/35'
                      : 'text-muted hover:text-content hover:bg-hover border border-transparent'
                  )}
                >
                  全部 ({tabItems.length})
                </button>
                {subCategories.map((sc) => (
                  <button
                    key={sc.name}
                    type="button"
                    onClick={() => pickSubCategory(sc.name)}
                    className={cn(
                      'tap px-2.5 py-1 rounded-lg text-xs font-medium transition-colors',
                      subCategory === sc.name
                        ? 'bg-accent/15 text-accent border border-accent/35'
                        : 'text-muted hover:text-content hover:bg-hover border border-transparent'
                    )}
                  >
                    {sc.name}
                    <span className="ml-1 text-[11px] opacity-70 tabular-nums">{sc.count}</span>
                  </button>
                ))}
              </>
            ) : (
              <span className="text-xs text-faint">
                {tab === 'sports'
                  ? '聚合国内体育 + 国际体育全部赛事频道 · 点击卡片即刻弹出观看'
                  : tab === 'fav'
                    ? '你收藏的常看电视频道'
                    : tab === 'recent'
                      ? '最近观看过的直播频道'
                      : '点击任意频道卡片弹出沉浸式播放器观看'}
              </span>
            )}
          </div>

          {/* 测活 / 可播筛选 */}
          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            {ffmpegInstalled === false && (
              <button
                type="button"
                disabled={installingFfmpeg}
                onClick={() => void handleInstallFfmpeg()}
                className="px-2.5 py-1 rounded-lg text-xs border border-amber-500/40 bg-amber-500/15 text-amber-400 hover:bg-amber-500/25 transition-colors disabled:opacity-50"
                title="一键下载内置 ffmpeg 解码器，解锁 MPEG-2 / MP2 / AC-3 广电编码央视与卫视频道"
              >
                {installingFfmpeg ? '正在安装广电解码器…' : '⚡ 安装广电解码器（解锁更多央视）'}
              </button>
            )}
            {ffmpegMsg && (
              <span className="text-xs text-amber-400/90">{ffmpegMsg}</span>
            )}
            {isProbing ? (
              <button
                type="button"
                onClick={() => {
                  autoCancelledRef.current = true;
                  cancel();
                }}
                className="btn-ghost btn-sm text-xs text-danger"
                title="点击停止自动测活"
              >
                停止测活 ({progress?.done ?? 0}/{progress?.total ?? 0})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  autoCancelledRef.current = false;
                  void probe(filteredItems.map((m) => m.channel));
                }}
                disabled={filteredItems.length === 0}
                className="btn-ghost btn-sm text-xs"
                title="自动后台持续测活；点击可立即补测当前列表剩余频道"
              >
                <Icon name="bolt" className="w-3.5 h-3.5 text-accent" />
                补测全页 ({filteredItems.length})
              </button>
            )}

            {aliveStats.playable > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setAliveFilter((v) => (v === 'green' ? 'off' : 'green'))}
                  className={cn(
                    'tap px-2.5 py-1 rounded-lg text-xs border transition-colors',
                    aliveFilter === 'green'
                      ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/40 font-medium'
                      : 'border-line text-muted hover:text-content bg-chip/60'
                  )}
                >
                  🟢 绿点 {aliveStats.green}
                </button>
                <button
                  type="button"
                  onClick={() => setAliveFilter((v) => (v === 'ok' ? 'off' : 'ok'))}
                  className={cn(
                    'tap px-2.5 py-1 rounded-lg text-xs border transition-colors',
                    aliveFilter === 'ok'
                      ? 'bg-accent/15 text-accent border-accent/40 font-medium'
                      : 'border-line text-muted hover:text-content bg-chip/60'
                  )}
                >
                  可播 {aliveStats.playable}
                </button>
                <button
                  type="button"
                  onClick={clear}
                  className="px-2 py-1 rounded-lg text-xs text-faint hover:text-content transition-colors"
                  title="清空测活缓存"
                >
                  清缓存
                </button>
              </>
            )}

            {tab === 'recent' && recent.length > 0 && (
              <button
                type="button"
                onClick={clearRecent}
                className="px-2.5 py-1 rounded-lg text-xs text-faint hover:text-danger transition-colors"
              >
                清空历史
              </button>
            )}
          </div>
        </div>

        {(hint || failedCount > 0) && (
          <div className="flex items-center justify-between gap-2 text-xs text-faint pt-1">
            <span>{hint}</span>
            {failedCount > 0 && (
              <span className="text-warning">
                {failedCount} 个直播订阅拉取失败，其余源已正常加载
              </span>
            )}
          </div>
        )}
      </section>

      {/* ==================== 频道卡片墙 ==================== */}
      {(tab === 'international' || tab === 'sports') && <ProxyHint context="live" />}
      {loading && channels.length > 0 && (
        <p role="status" className="text-xs text-faint">
          正在加载其余直播订阅，频道会陆续增加…
        </p>
      )}
      {loading && filteredItems.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-3">
          {Array.from({ length: 21 }).map((_, i) => (
            <div key={i} className="card p-3.5 h-24 animate-pulse bg-chip/70" />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <EmptyState
          title={
            tab === 'fav'
              ? '还没有收藏频道'
              : tab === 'recent'
                ? '还没有最近观看记录'
                : '当前筛选条件下暂无频道'
          }
          description={
            tab === 'fav'
              ? '点击频道卡片右上角的星标即可收藏常看电视频道'
              : aliveFilter !== 'off' || keyword
                ? '试试清空关键词或放宽可用性筛选'
                : '可在右上角「设置 → 直播源」中启用或添加 M3U 直播订阅'
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-3">
            {visibleItems.map((item) => (
              <LiveChannelCard
                key={item.channel.url}
                item={item}
                active={item.channel.url === currentUrl}
                isFav={favUrlSet.has(item.channel.url)}
                probe={probeResults.get(item.channel.url)}
                showRegion={tab === 'all' || tab === 'sports' || tab === 'fav' || tab === 'recent'}
                imageProxyMode={imageProxyMode}
                customImageProxy={customImageProxy}
                onSelect={handleSmartSelect}
                onToggleFav={handleToggleFav}
              />
            ))}
          </div>

          {filteredItems.length > visibleCount && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                className="btn-ghost px-6 py-2 text-xs"
              >
                加载更多（剩余 {filteredItems.length - visibleCount} 个频道）
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const LiveChannelCard = memo(function LiveChannelCard({
  item,
  active,
  isFav,
  probe,
  showRegion,
  imageProxyMode,
  customImageProxy,
  onSelect,
  onToggleFav,
}: {
  item: ClassifiedChannel;
  active: boolean;
  isFav: boolean;
  probe?: ProbeResult;
  showRegion: boolean;
  imageProxyMode: 'direct' | 'proxy' | 'custom';
  customImageProxy: string;
  onSelect: (ch: LiveChannelItem) => void;
  onToggleFav: (ch: LiveChannelItem) => void;
}) {
  const { channel, region, subCategory } = item;
  const [logoFailed, setLogoFailed] = useState(false);
  const logoUrl = useMemo(() => resolveChannelLogoUrl(channel, region), [channel, region]);
  useEffect(() => {
    setLogoFailed(false);
  }, [logoUrl]);
  const speedText = probe?.ok ? formatSpeed(probe.kbps) : null;
  const isSlow = probe ? isSlowSource(probe) : false;
  const statusColor = !probe
    ? null
    : !probe.ok
      ? 'bg-danger/80'
      : probe.level === 'segment' && !isSlow
        ? 'bg-emerald-500'
        : 'bg-amber-400';

  const initials = (channel.name || 'TV').replace(/[^A-Za-z0-9\u4e00-\u9fff]/g, '').slice(0, 2).toUpperCase() || 'TV';

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(channel)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(channel);
        }
      }}
      className={cn(
        'group card cv-auto relative p-3.5 max-sm:p-2.5 cursor-pointer flex flex-col justify-between gap-2.5 text-left transition-[border-color,box-shadow,background-color]',
        'hover:border-accent/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
        active && 'border-2 border-accent ring-2 ring-accent/40 bg-accent/10 shadow-[0_0_24px_-4px_rgba(245,158,11,0.45)]'
      )}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        {/* 台标或首字徽标 */}
        <div className="w-10 h-10 max-sm:w-8 max-sm:h-8 rounded-xl bg-chip border border-line/70 shrink-0 flex items-center justify-center overflow-hidden">
          {logoUrl && !logoFailed ? (
            <SmartImage
              url={logoUrl}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={channel.name}
              className="w-full h-full object-contain p-1"
              onExhausted={() => setLogoFailed(true)}
            />
          ) : (
            <span className="text-xs font-bold text-accent tracking-tight">{initials}</span>
          )}
        </div>

        {/* 频道名 + 分类 */}
        <div className="min-w-0 flex-1 pr-5 max-sm:pr-7">
          <div
            className="text-sm font-semibold leading-snug text-content line-clamp-2 break-words group-hover:text-accent transition-colors"
            title={channel.name}
          >
            {channel.name}
          </div>
          <div className="flex items-center gap-1 mt-1 flex-wrap">
            {active && (
              <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-accent text-on-accent font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                播放中
              </span>
            )}
            {showRegion && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-chip text-muted font-medium">
                {regionLabel(region)}
              </span>
            )}
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-chip/70 text-faint truncate max-w-[110px]">
              {subCategory}
            </span>
          </div>
        </div>

        {/* 收藏星标 */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFav(channel);
          }}
          aria-label={isFav ? '取消收藏' : '收藏频道'}
          title={isFav ? '取消收藏' : '收藏频道'}
          className={cn(
            'tap absolute top-1 right-1 sm:top-2.5 sm:right-2.5 inline-flex items-center justify-center p-1 rounded-lg transition-[opacity,color,background-color]',
            isFav
              ? 'text-amber-400 hover:bg-amber-400/15'
              : 'text-faint/80 touch-reveal hover:text-amber-400 hover:bg-hover'
          )}
        >
          <svg className="w-4 h-4" fill={isFav ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.8}
              d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
            />
          </svg>
        </button>
      </div>

      {/* 底部状态与速度行 */}
      <div className="flex items-center justify-between text-xs pt-1 border-t border-line/40">
        <span className="inline-flex items-center gap-1.5 text-faint">
          {statusColor ? (
            <>
              <span className={cn('w-2 h-2 rounded-full shrink-0', statusColor)} />
              <span>
                {!probe?.ok
                  ? probe?.timedOut
                    ? '超时'
                    : '不可用'
                  : isSlow
                    ? '偏慢'
                    : '可播'}
              </span>
            </>
          ) : (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-accent/60 group-hover:bg-accent" />
              <span className="group-hover:text-accent transition-colors">点击播放</span>
            </>
          )}
        </span>

        {probe?.ok && (probe.ms || speedText) && (
          <span className="tabular-nums text-[11px] font-medium text-emerald-500">
            {probe.ms ? `${probe.ms}ms` : ''}
            {probe.ms && speedText ? ' · ' : ''}
            {speedText ?? ''}
          </span>
        )}
      </div>
    </div>
  );
});
