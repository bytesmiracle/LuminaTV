'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type Hls from 'hls.js';
import { Header } from '@/components/header';
import { SHORTS_RESTORE_EVENT } from '@/lib/mini-player';
import {
  isDesktopApp,
  isStandalonePopup,
  openPlayerWindow,
  SHORTS_POPUP_STORAGE_KEY,
} from '@/lib/desktop-window';
import { SiteFooter } from '@/components/site-footer';
import { SmartImage } from '@/components/smart-image';
import { EmptyState, LoadingState } from '@/components/states';
import { enqueueBatchDownloads, enqueueDownload } from '@/lib/download-events';
import { useToast } from '@/components/toast';
import { Icon } from '@/components/icon';
import { useTvMode } from '@/components/tv-shell';
import { useMiniPlayerStore } from '@/lib/mini-player';
import { useLiveProbe, type ProbeResult } from '@/components/use-live-probe';
import {
  buildAccelProxyUrl,
  createHlsLoader,
  isNativeDirectMediaUrl,
  resolvePlayableMediaUrl,
} from '@/lib/hls-loader';
import { getNextEpisodePrefetcher, getVideoPrefetcher } from '@/lib/video-prefetcher';
import { loadCacheSettings } from '@/lib/video-cache';
import {
  DEFAULT_ACCEL_STATE,
  PlaybackAccelBadge,
  measureBufferedAhead,
  type PlaybackAccelState,
} from '@/components/playback-accel-badge';
import { isSlowSource } from '@/lib/live-channel-filter';
import {
  buildShortsFeedCacheKey,
  buildShortsSourceSignature,
  getSmartCache,
  setSmartCache,
} from '@/lib/smart-cache';
import { LIVE_PROBE_TTL_MS, resolveSource, useAppFields, useAppStore } from '@/lib/store';
import { isAdultSourceConfig } from '@/lib/adult-filter';
import type { ShortFeedItem, ShortSourceVariant, SourceConfig } from '@/lib/types';
import { buildWatchUrl, cn } from '@/lib/utils';

type ShortCategory = 'all' | 'liveaction' | 'urban' | 'ancient' | 'anime2d3d' | 'adult' | 'adult_ai';

const CATEGORIES: Array<{ id: ShortCategory; label: string; desc: string; adultOnly?: boolean }> = [
  { id: 'all', label: '全部短剧', desc: '纯净聚合真人短剧与 2D/3D 漫剧，不含长剧电影综艺' },
  { id: 'liveaction', label: '真人短剧', desc: '全网热门真人微短剧、爽文反转与高能连播' },
  { id: 'urban', label: '都市 · 甜宠', desc: '现代都市、霸总甜宠、战神逆袭、萌宝爽剧' },
  { id: 'ancient', label: '古装 · 仙侠', desc: '古装穿越、重生复仇、玄幻修仙热门短剧' },
  { id: 'anime2d3d', label: '2D / 3D 漫剧', desc: '动态漫、沙雕动画与 2D/3D 爽文漫剧专区' },
  { id: 'adult', label: '成人短剧', desc: '独立聚合已启用的成人剧情与短剧源（关闭成人源自动隐藏）', adultOnly: true },
  { id: 'adult_ai', label: 'AI 成人短剧', desc: '直连 AI 短剧/AI 漫剧专区（3,800+ 部可翻页，关闭成人源自动隐藏）', adultOnly: true },
];

const CUSTOM_FEED_KEY = 'lumina-shorts-custom-feed';
const MINI_SHORT_CACHE_KEY = 'lumina-shorts-mini-cache';

const shortProbeUrl = (it: ShortFeedItem): string => it.episodes?.[0] || it.videoUrl || '';

function formatShortProbeBadge(r: ProbeResult | undefined): {
  label: string;
  tone: 'fast' | 'slow' | 'bad' | 'idle';
} {
  if (!r) return { label: '待测速', tone: 'idle' };
  if (!r.ok) return { label: r.timedOut ? '超时' : '不可达', tone: 'bad' };
  const slow = isSlowSource(r);
  const speedStr =
    typeof r.kbps === 'number' && r.kbps >= 1000
      ? `${(r.kbps / 1000).toFixed(1)}M`
      : typeof r.ms === 'number'
        ? r.ms >= 1000
          ? `${(r.ms / 1000).toFixed(1)}s`
          : `${r.ms}ms`
        : '可播';
  if (r.level === 'segment' && !slow) {
    return { label: speedStr, tone: 'fast' };
  }
  return { label: slow ? `偏慢 ${speedStr}` : speedStr, tone: 'slow' };
}

/**
 * 短视频频道：先分类浏览海报卡片墙，点击任意卡片弹出居中沉浸式刷流弹窗，支持滚轮/方向键/手势上下连刷。
 */
const loadHls = () => import('hls.js').then((m) => m.default);

export default function ShortsPage() {
  useEffect(() => {
    void loadHls().catch(() => {});
  }, []);
  const store = useAppFields(
    'adFilter',
    'coverAspect',
    'customAPIs',
    'customImageProxy',
    'envSources',
    'imageProxyMode',
    'proxyPlayback',
    'selectedKeys',
    'yellowFilter',
  );
  const tvActive = useTvMode();
  const tvBackPressRef = useRef(0);
  const { toast } = useToast();
  const { results: probeResults, progress: probeProgress, probe: probeShorts, cancel: cancelProbe, isProbing } = useLiveProbe();

  const [category, setCategory] = useState<ShortCategory>('all');
  const [keyword, setKeyword] = useState('');
  const [sortBySpeed, setSortBySpeed] = useState(false);
  const [onlyFast, setOnlyFast] = useState(false);
  const [items, setItems] = useState<ShortFeedItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [episodeIndex, setEpisodeIndex] = useState(0);
  const [selectedSourceIdx, setSelectedSourceIdx] = useState(0);
  const [episodeDrawerOpen, setEpisodeDrawerOpen] = useState(false);
  const [sourceDrawerOpen, setSourceDrawerOpen] = useState(false);
  const [restoredShort, setRestoredShort] = useState<ShortFeedItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [streamStatusMsg, setStreamStatusMsg] = useState<string | null>(null);
  const [customFeedUrl, setCustomFeedUrl] = useState('');
  const [customDraft, setCustomDraft] = useState('');
  const [feedBoxOpen, setFeedBoxOpen] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<'cached' | 'refreshing' | null>(null);
  const [accelState, setAccelState] = useState<PlaybackAccelState>(DEFAULT_ACCEL_STATE);
  const [accelOpen, setAccelOpen] = useState(false);
  const [chromeHover, setChromeHover] = useState(true);
  const chromeHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pokeShortChrome = useCallback(() => {
    setChromeHover(true);
    if (chromeHideTimerRef.current) clearTimeout(chromeHideTimerRef.current);
    chromeHideTimerRef.current = setTimeout(() => {
      setChromeHover(false);
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (chromeHideTimerRef.current) clearTimeout(chromeHideTimerRef.current);
    };
  }, []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const feedAbortRef = useRef<AbortController | null>(null);
  const probeCancelledRef = useRef(false);
  const wheelLockRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const initialStartTimeRef = useRef<number>(0);
  const currentTimeRef = useRef<number>(0);
  const preserveEpisodeOnOpenRef = useRef<boolean>(false);
  const initDramaKeyRef = useRef<string>('');
  const triedSourcesRef = useRef<Set<number>>(new Set());
  const streamReadyRef = useRef<boolean>(false);
  const probeResultsRef = useRef(probeResults);
  probeResultsRef.current = probeResults;
  const switchNextRef = useRef<(reasonToast?: string) => boolean>(() => false);
  const modalSnapshotRef = useRef<{
    item: ShortFeedItem | null;
    epIdx: number;
    url: string;
    proxyPlayback: boolean;
  }>({ item: null, epIdx: 0, url: '', proxyPlayback: false });

  useEffect(() => {
    try {
      const saved = localStorage.getItem(CUSTOM_FEED_KEY) || '';
      setCustomFeedUrl(saved);
      setCustomDraft(saved);
    } catch { /* 忽略 */ }
  }, []);

  const sources = useMemo(() => {
    const seen = new Set<string>();
    const health = useAppStore.getState().sourceHealth;
    const list = store.selectedKeys
      .map((k) => resolveSource(store, k))
      .filter((s): s is SourceConfig => {
        if (!s || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      });
    // 按当前健康度与响应速度排序（仅在源集合变化时重排，避免测速写入 store 导致列表复位）
    return list.sort((a, b) => {
      const ha = health[a.key];
      const hb = health[b.key];
      const sa = ha?.ok ? ha.ms || 1000 : ha ? 90_000 : 10_000;
      const sb = hb?.ok ? hb.ms || 1000 : hb ? 90_000 : 10_000;
      return sa - sb;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.selectedKeys, store.customAPIs, store.envSources]);

  const adultEnabled = !store.yellowFilter;
  const visibleCategories = useMemo(
    () => CATEGORIES.filter((c) => !c.adultOnly || adultEnabled),
    [adultEnabled]
  );

  useEffect(() => {
    if (!adultEnabled && (category === 'adult' || category === 'adult_ai')) setCategory('all');
  }, [adultEnabled, category]);

  const targetSources = useMemo(() => {
    if (category === 'adult' || category === 'adult_ai') {
      const selectedAdult = sources.filter((s) => isAdultSourceConfig(s));
      const pool: SourceConfig[] =
        selectedAdult.length > 0
          ? selectedAdult
          : (() => {
              const fallbackPool: SourceConfig[] = [...store.customAPIs, ...store.envSources];
              const seen = new Set<string>();
              const out: SourceConfig[] = [];
              for (const s of fallbackPool) {
                if (!s?.url || seen.has(s.url) || !isAdultSourceConfig(s)) continue;
                seen.add(s.url);
                out.push(s);
              }
              return out;
            })();
      if (category === 'adult_ai') {
        // 优先把已知含 3800+ 部 AI短剧专区的源排在最前面
        return [...pool]
          .sort((a, b) => {
            const sa = /thzy|fqzy|hsckzy/i.test(`${a.name} ${a.url}`) ? 0 : 1;
            const sb = /thzy|fqzy|hsckzy/i.test(`${b.name} ${b.url}`) ? 0 : 1;
            return sa - sb;
          })
          .slice(0, 24);
      }
      return pool.slice(0, 24);
    }
    return sources.filter((s) => !isAdultSourceConfig(s)).slice(0, 32);
  }, [sources, category, store.customAPIs, store.envSources]);

  const targetSourcesRef = useRef(targetSources);
  targetSourcesRef.current = targetSources;
  const targetSignature = useMemo(() => buildShortsSourceSignature(targetSources), [targetSources]);

  const loadFeed = useCallback(
    async (targetPage = 1, append = false, opts?: { forceNetwork?: boolean }) => {
      feedAbortRef.current?.abort();
      const ctrl = new AbortController();
      feedAbortRef.current = ctrl;

      const currentSources = targetSourcesRef.current;
      const cacheKey = buildShortsFeedCacheKey(category, targetPage, targetSignature, customFeedUrl);
      let showedCache = false;

      if (!append && !opts?.forceNetwork) {
        const hit = await getSmartCache<{ list?: ShortFeedItem[]; hasMore?: boolean }>(cacheKey);
        if (ctrl.signal.aborted) return;
        if (hit?.data?.list && hit.data.list.length > 0) {
          showedCache = true;
          setItems(hit.data.list);
          setPage(targetPage);
          setHasMore(Boolean(hit.data.hasMore));
          setLoading(false);
          setCacheNotice(hit.stale ? 'refreshing' : 'cached');
          if (!hit.stale) return;
        }
      }

      if (append) {
        setLoadingMore(true);
      } else if (!showedCache) {
        setLoading(true);
        setActiveIndex(null);
        setCacheNotice(null);
      }

      try {
        const res = await fetch('/api/shorts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            sources: currentSources,
            category,
            page: targetPage,
            allowAdult: adultEnabled,
            customFeedUrl,
          }),
        });
        if (!res.ok) throw new Error('拉取短剧流失败');
        const data = (await res.json()) as { list?: ShortFeedItem[]; hasMore?: boolean };
        if (ctrl.signal.aborted) return;
        const incoming = data.list ?? [];
        setPage(targetPage);
        setHasMore(Boolean(data.hasMore));
        setCacheNotice(incoming.length > 0 ? 'cached' : null);
        if (incoming.length > 0) {
          void setSmartCache(
            cacheKey,
            { list: incoming, hasMore: Boolean(data.hasMore) },
            { kind: 'shorts-feed', category, priority: category === 'all' ? 7 : 6 }
          );
        }
        setItems((prev) => {
          if (!append) return incoming;
          const seen = new Set(prev.map((x) => x.title.toLowerCase()));
          const merged = [...prev];
          for (const it of incoming) {
            if (!seen.has(it.title.toLowerCase())) {
              seen.add(it.title.toLowerCase());
              merged.push(it);
            }
          }
          return merged;
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!showedCache) {
          toast(err instanceof Error ? err.message : '短剧加载失败', 'error');
          if (!append) setItems([]);
        }
        setCacheNotice(showedCache ? 'cached' : null);
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [targetSignature, category, adultEnabled, customFeedUrl, toast]
  );

  useEffect(() => {
    if (targetSignature || customFeedUrl) {
      void loadFeed(1, false);
    } else {
      feedAbortRef.current?.abort();
      setItems([]);
      setCacheNotice(null);
      setLoading(false);
    }
    return () => {
      feedAbortRef.current?.abort();
    };
  }, [loadFeed, targetSignature, customFeedUrl]);

  // 短剧卡片自动后台测速（6 小时内已有结果跳过）
  useEffect(() => {
    if (loading || probeCancelledRef.current || isProbing || items.length === 0) return;
    const now = Date.now();
    const cached = useAppStore.getState().liveProbeResults;
    const targets = items
      .map((it) => ({ url: shortProbeUrl(it) }))
      .filter((t) => {
        if (!t.url) return false;
        const e = cached[t.url];
        return !e || now - e.timestamp >= LIVE_PROBE_TTL_MS;
      });
    if (targets.length === 0) return;
    const timer = window.setTimeout(() => {
      void probeShorts(targets, { silent: true });
    }, 550);
    return () => window.clearTimeout(timer);
  }, [loading, isProbing, items, probeShorts]);

  const probeStats = useMemo(() => {
    let fast = 0;
    let ok = 0;
    for (const it of items) {
      const r = probeResults.get(shortProbeUrl(it));
      if (!r?.ok) continue;
      ok += 1;
      if (r.level === 'segment' && !isSlowSource(r)) fast += 1;
    }
    return { fast, ok };
  }, [items, probeResults]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    let list = !q
      ? items
      : items.filter(
          (i) =>
            i.title.toLowerCase().includes(q) ||
            (i.typeName || '').toLowerCase().includes(q) ||
            (i.sourceName || '').toLowerCase().includes(q)
        );

    if (onlyFast) {
      list = list.filter((i) => {
        const r = probeResults.get(shortProbeUrl(i));
        return Boolean(r?.ok && !isSlowSource(r));
      });
    }

    if (sortBySpeed) {
      list = [...list].sort((a, b) => {
        const ra = probeResults.get(shortProbeUrl(a));
        const rb = probeResults.get(shortProbeUrl(b));
        const scoreOf = (r: typeof ra): number => {
          if (!r) return 50_000;
          if (!r.ok) return 999_999;
          const penalty = r.level === 'segment' && !isSlowSource(r) ? 0 : 10_000;
          return penalty + (r.ms ?? 2000);
        };
        return scoreOf(ra) - scoreOf(rb);
      });
    }

    return list;
  }, [items, keyword, onlyFast, sortBySpeed, probeResults]);

  const current =
    activeIndex !== null
      ? filteredItems[activeIndex] ?? null
      : restoredShort;
  const altSources: ShortSourceVariant[] = useMemo(() => {
    if (!current) return [];
    if (current.altSources && current.altSources.length > 0) return current.altSources;
    return [
      {
        id: current.id,
        sourceKey: current.sourceKey,
        sourceName: current.sourceName,
        sourceUrl: current.sourceUrl,
        vodId: current.vodId,
        videoUrl: current.videoUrl,
        episodeCount: current.episodeCount,
        episodes: current.episodes,
        remarks: current.remarks,
      },
    ];
  }, [current]);
  const activeVariant = altSources[Math.min(selectedSourceIdx, Math.max(0, altSources.length - 1))] ?? null;
  const currentEpisodes =
    activeVariant?.episodes && activeVariant.episodes.length > 1 ? activeVariant.episodes : null;
  const activeVideoUrl = activeVariant
    ? currentEpisodes?.[Math.min(episodeIndex, currentEpisodes.length - 1)] || activeVariant.videoUrl
    : '';

  useEffect(() => {
    modalSnapshotRef.current = {
      item: current,
      epIdx: episodeIndex,
      url: activeVideoUrl,
      proxyPlayback: store.proxyPlayback,
    };
  }, [current, episodeIndex, activeVideoUrl, store.proxyPlayback]);

  const scoreVariantIdx = useCallback(
    (v: ShortSourceVariant, probeMap: Map<string, ReturnType<typeof useLiveProbe>['results'] extends Map<string, infer V> ? V : never>, storeCache?: Record<string, { ok: boolean; ms?: number; level?: string; timestamp: number }>) => {
      const u = v.episodes?.[0] || v.videoUrl;
      const now = Date.now();
      const fromHook = u ? probeMap.get(u) : undefined;
      const r = fromHook ?? (u && storeCache?.[u] && now - storeCache[u].timestamp < LIVE_PROBE_TTL_MS ? storeCache[u] : undefined);
      if (!r) return 50_000; // 未测速优先于已确认不可达
      if (!r.ok) return 999_999;
      const slow = (r.ms ?? 0) >= 600;
      return (r.level === 'segment' && !slow ? 0 : 10_000) + (r.ms ?? 2000);
    },
    []
  );

  const switchToNextUntriedSource = useCallback(
    (reasonToast?: string): boolean => {
      if (altSources.length <= 1) return false;
      const storeCached = useAppStore.getState().liveProbeResults;
      let nextIdx = -1;
      let nextScore = Number.POSITIVE_INFINITY;
      altSources.forEach((v, idx) => {
        if (triedSourcesRef.current.has(idx)) return;
        const sc = scoreVariantIdx(v, probeResultsRef.current, storeCached);
        if (sc < nextScore) {
          nextScore = sc;
          nextIdx = idx;
        }
      });
      if (nextIdx >= 0) {
        setStreamStatusMsg(`正自动切换备用片源 (${triedSourcesRef.current.size}/${altSources.length})：${altSources[nextIdx].sourceName}`);
        setSelectedSourceIdx(nextIdx);
        if (reasonToast) toast(reasonToast, 'info');
        return true;
      }
      setStreamStatusMsg('当前剧集全部片源均暂时不可用，请换一部或打开「换源」重试');
      return false;
    },
    [altSources, scoreVariantIdx, toast]
  );
  switchNextRef.current = switchToNextUntriedSource;

  // 切换到不同短剧时重置集数与源抽屉（若存在多源则自动选已测速最快的可用源并后台补测备选源）
  useEffect(() => {
    const dramaKey = current ? `${activeIndex ?? 'r'}:${current.id}` : '';
    if (!current) {
      initDramaKeyRef.current = '';
      triedSourcesRef.current = new Set();
      streamReadyRef.current = false;
      setStreamStatusMsg(null);
      setSelectedSourceIdx(0);
      return;
    }
    if (initDramaKeyRef.current === dramaKey) return;
    initDramaKeyRef.current = dramaKey;
    triedSourcesRef.current = new Set();
    streamReadyRef.current = false;
    setStreamStatusMsg(null);

    if (preserveEpisodeOnOpenRef.current) {
      preserveEpisodeOnOpenRef.current = false;
      setSourceDrawerOpen(false);
      return;
    }
    setEpisodeIndex(0);
    setEpisodeDrawerOpen(false);
    setSourceDrawerOpen(false);

    const variants = current.altSources && current.altSources.length > 1 ? current.altSources : [];
    if (variants.length <= 1) {
      setSelectedSourceIdx(0);
      return;
    }
    const cached = useAppStore.getState().liveProbeResults;
    let bestIdx = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    const missingTargets: Array<{ url: string }> = [];
    const now = Date.now();
    variants.forEach((v, idx) => {
      const u = v.episodes?.[0] || v.videoUrl;
      const r = u ? cached[u] : undefined;
      const sc = scoreVariantIdx(v, probeResultsRef.current, cached);
      if (sc < bestScore) {
        bestScore = sc;
        bestIdx = idx;
      }
      if (u && (!r || now - r.timestamp >= LIVE_PROBE_TTL_MS)) {
        missingTargets.push({ url: u });
      }
    });
    setSelectedSourceIdx(bestIdx);
    if (missingTargets.length > 0) {
      void probeShorts(missingTargets, { silent: true });
    }
  }, [activeIndex, current, probeShorts, scoreVariantIdx]);

  // 后台测速刚完成时：若当前选中线路尚未起播且测出已失败，立即直跳到实测可播的最快片源
  useEffect(() => {
    if (!current || streamReadyRef.current || altSources.length <= 1) return;
    const curVariant = altSources[selectedSourceIdx];
    const curUrl = curVariant ? curVariant.episodes?.[0] || curVariant.videoUrl : '';
    const curProbe = curUrl ? probeResults.get(curUrl) : undefined;
    if (!curProbe || curProbe.ok) return;

    let fastIdx = -1;
    let fastScore = Number.POSITIVE_INFINITY;
    altSources.forEach((v, idx) => {
      if (idx === selectedSourceIdx || triedSourcesRef.current.has(idx)) return;
      const u = v.episodes?.[0] || v.videoUrl;
      const r = u ? probeResults.get(u) : undefined;
      if (r?.ok) {
        const sc = scoreVariantIdx(v, probeResults);
        if (sc < fastScore) {
          fastScore = sc;
          fastIdx = idx;
        }
      }
    });
    if (fastIdx >= 0) {
      triedSourcesRef.current.add(selectedSourceIdx);
      setStreamStatusMsg(`检测到当前线路不可达，已切换：${altSources[fastIdx].sourceName}`);
      setSelectedSourceIdx(fastIdx);
    }
  }, [current, altSources, selectedSourceIdx, probeResults, scoreVariantIdx]);

  const togglePlayPause = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, []);

  const buildShortMiniSession = useCallback(
    (item: ShortFeedItem, epIdx: number, videoUrl: string, sec: number, autoPlayOnSwitch = false) => {
      try {
        sessionStorage.setItem(MINI_SHORT_CACHE_KEY, JSON.stringify(item));
      } catch { /* 忽略 */ }
      const totalEp = item.episodes && item.episodes.length > 1 ? item.episodes.length : 1;
      return {
        mode: 'vod' as const,
        badgeLabel: '短剧',
        shortsId: item.id,
        shortsEp: epIdx,
        watchHref: `/shorts?short=${encodeURIComponent(item.id)}&ep=${epIdx}`,
        url: videoUrl,
        title: item.title,
        episodeLabel: totalEp > 1 ? `第${epIdx + 1}集` : item.typeName || '短剧',
        currentTime: Math.max(0, sec),
        proxyPlayback: store.proxyPlayback,
        autoPlayOnSwitch,
      };
    },
    [store.proxyPlayback]
  );

  const minimizeToMiniPlayer = useCallback(() => {
    const snap = modalSnapshotRef.current;
    if (snap.item && snap.url) {
      useMiniPlayerStore
        .getState()
        .openMiniPlayer(buildShortMiniSession(snap.item, snap.epIdx, snap.url, currentTimeRef.current || 0, false));
    }
    setActiveIndex(null);
    setRestoredShort(null);
  }, [buildShortMiniSession]);

  const closeModalCompletely = useCallback(() => {
    setActiveIndex(null);
    setRestoredShort(null);
  }, []);

  const openShortCard = useCallback(
    (item: ShortFeedItem, idx: number) => {
      // 桌面原生应用主界面：弹出独立无头竖屏短剧窗（支持大窗 ↔ 摸鱼小窗、置顶切换、关主界面不中断）
      if (isDesktopApp() && !isStandalonePopup()) {
        const payload = { item, list: filteredItems, index: idx };
        try {
          localStorage.setItem(SHORTS_POPUP_STORAGE_KEY, JSON.stringify(payload));
        } catch { /* 忽略 */ }
        if (typeof BroadcastChannel !== 'undefined') {
          const ch = new BroadcastChannel('lumina-shorts-sync-v1');
          ch.postMessage({ type: 'select-short', payload });
          ch.close();
        }
        openPlayerWindow({
          id: 'shorts',
          url: '/player-pop?mode=shorts',
          title: item.title,
          width: 460,
          height: 760,
          topmost: false,
        });
        return;
      }
      // 若当前短剧悬浮小窗已打开，点选别的短剧直接在该小窗里无缝切换播放
      const activeMiniVod = useMiniPlayerStore.getState().vod;
      if (activeMiniVod?.shortsId) {
        const url = item.episodes?.[0] || item.videoUrl;
        useMiniPlayerStore.getState().openMiniPlayer(buildShortMiniSession(item, 0, url, 0, true));
        toast(`已在悬浮小窗切换：${item.title}`, 'success');
        return;
      }
      initialStartTimeRef.current = 0;
      currentTimeRef.current = 0;
      setRestoredShort(null);
      setActiveIndex(idx);
    },
    [buildShortMiniSession, filteredItems, toast]
  );

  // 离开 /shorts 页面时若短剧弹窗仍开着，自动缩成悬浮小窗
  useEffect(() => {
    return () => {
      const snap = modalSnapshotRef.current;
      if (snap.item && snap.url) {
        try {
          sessionStorage.setItem(MINI_SHORT_CACHE_KEY, JSON.stringify(snap.item));
        } catch { /* 忽略 */ }
        const totalEp = snap.item.episodes && snap.item.episodes.length > 1 ? snap.item.episodes.length : 1;
        useMiniPlayerStore.getState().openMiniPlayer({
          mode: 'vod',
          badgeLabel: '短剧',
          shortsId: snap.item.id,
          shortsEp: snap.epIdx,
          watchHref: `/shorts?short=${encodeURIComponent(snap.item.id)}&ep=${snap.epIdx}`,
          url: snap.url,
          title: snap.item.title,
          episodeLabel: totalEp > 1 ? `第${snap.epIdx + 1}集` : snap.item.typeName || '短剧',
          currentTime: Math.max(0, currentTimeRef.current || 0),
          proxyPlayback: snap.proxyPlayback,
        });
      }
    };
  }, []);

  // 从悬浮小窗点击「回到播放」还原短剧大窗（含跨页带 ?short=... 返回）
  const restoreShortModal = useCallback(
    (shortsId: string, ep: number, startSec: number) => {
      const idx = filteredItems.findIndex((i) => i.id === shortsId);
      preserveEpisodeOnOpenRef.current = true;
      initialStartTimeRef.current = Math.max(0, startSec || 0);
      currentTimeRef.current = initialStartTimeRef.current;
      setEpisodeIndex(Math.max(0, ep || 0));
      setEpisodeDrawerOpen(false);
      if (idx >= 0) {
        setRestoredShort(null);
        setActiveIndex(idx);
        return;
      }
      try {
        const raw = sessionStorage.getItem(MINI_SHORT_CACHE_KEY);
        if (raw) {
          const cached = JSON.parse(raw) as ShortFeedItem;
          if (cached?.id === shortsId) {
            setRestoredShort(cached);
            setActiveIndex(null);
          }
        }
      } catch { /* 忽略 */ }
    },
    [filteredItems]
  );

  useEffect(() => {
    const onRestore = (evt: Event) => {
      const detail = (evt as CustomEvent<{ shortsId?: string; ep?: number; currentTime?: number }>).detail;
      if (!detail?.shortsId) return;
      restoreShortModal(detail.shortsId, detail.ep ?? 0, detail.currentTime ?? 0);
    };
    window.addEventListener(SHORTS_RESTORE_EVENT, onRestore);
    return () => window.removeEventListener(SHORTS_RESTORE_EVENT, onRestore);
  }, [restoreShortModal]);

  useEffect(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const shortId = sp.get('short');
      if (shortId) {
        const ep = Number(sp.get('ep')) || 0;
        const t = Number(sp.get('t')) || 0;
        restoreShortModal(shortId, ep, t);
        window.history.replaceState(null, '', '/shorts');
      }
    } catch { /* 忽略 */ }
  }, [restoreShortModal]);

  const handleVideoEnded = useCallback(() => {
    if (currentEpisodes && episodeIndex < currentEpisodes.length - 1) {
      setEpisodeIndex((e) => e + 1);
      return;
    }
    setActiveIndex((i) => {
      if (i === null || filteredItems.length === 0) return i;
      return i < filteredItems.length - 1 ? i + 1 : 0;
    });
  }, [currentEpisodes, episodeIndex, filteredItems.length]);

  const goPrev = useCallback(() => {
    setRestoredShort(null);
    setActiveIndex((i) => (i !== null && i > 0 ? i - 1 : i));
  }, []);

  const goNext = useCallback(() => {
    setRestoredShort(null);
    setActiveIndex((i) => {
      if (i === null || filteredItems.length === 0) return i;
      return i < filteredItems.length - 1 ? i + 1 : 0;
    });
  }, [filteredItems.length]);

  // 弹窗打开期间自动聚焦弹窗容器，并在捕获阶段拦截播放器快捷键（避免与 <video controls> 原生按键或聚焦按钮冲突）
  useEffect(() => {
    if (!current) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const key = e.key;
      const lower = key.toLowerCase();

      if (key === 'Escape') {
        if (tvActive && document.fullscreenElement) return;
        e.preventDefault();
        e.stopPropagation();
        if (tvActive) {
          if (episodeDrawerOpen) {
            setEpisodeDrawerOpen(false);
            return;
          }
          if (sourceDrawerOpen) {
            setSourceDrawerOpen(false);
            return;
          }
          const now = Date.now();
          if (now - tvBackPressRef.current < 2500) {
            tvBackPressRef.current = 0;
            setActiveIndex(null);
            setRestoredShort(null);
          } else {
            tvBackPressRef.current = now;
            toast('再按一次返回键退出短剧播放', 'info');
          }
          return;
        }
        minimizeToMiniPlayer();
      } else if (e.altKey && key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        setEpisodeIndex((ep) => Math.max(0, ep - 1));
      } else if (e.altKey && key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (currentEpisodes) setEpisodeIndex((ep) => Math.min(currentEpisodes.length - 1, ep + 1));
      } else if (key === '[') {
        e.preventDefault();
        e.stopPropagation();
        setEpisodeIndex((ep) => Math.max(0, ep - 1));
      } else if (key === ']') {
        e.preventDefault();
        e.stopPropagation();
        if (currentEpisodes) setEpisodeIndex((ep) => Math.min(currentEpisodes.length - 1, ep + 1));
      } else if (key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (tvActive && !document.fullscreenElement && currentEpisodes && currentEpisodes.length > 1) {
          setEpisodeIndex((ep) => Math.max(0, ep - 1));
        } else {
          const v = videoRef.current;
          if (v) v.currentTime = Math.max(0, (v.currentTime || 0) - 5);
        }
      } else if (key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (tvActive && !document.fullscreenElement && currentEpisodes && currentEpisodes.length > 1) {
          setEpisodeIndex((ep) => Math.min(currentEpisodes.length - 1, ep + 1));
        } else {
          const v = videoRef.current;
          if (v) {
            const cap = Number.isFinite(v.duration) ? v.duration : (v.currentTime || 0) + 5;
            v.currentTime = Math.min(cap, (v.currentTime || 0) + 5);
          }
        }
      } else if (key === 'ArrowDown' || lower === 'j') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      } else if (key === 'ArrowUp' || lower === 'k') {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
      } else if (tvActive && key === 'Enter' && !(target?.closest('button'))) {
        e.preventDefault();
        e.stopPropagation();
        const v = videoRef.current;
        if (!document.fullscreenElement && v?.requestFullscreen) {
          void v.requestFullscreen().catch(() => togglePlayPause());
        } else {
          togglePlayPause();
        }
      } else if (key === ' ' || e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        togglePlayPause();
      } else if (lower === 'm') {
        e.preventDefault();
        e.stopPropagation();
        setMuted((m) => !m);
      } else if (lower === 'f') {
        e.preventDefault();
        e.stopPropagation();
        const v = videoRef.current;
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else if (v?.requestFullscreen) {
          void v.requestFullscreen().catch(() => {});
        }
      } else if (lower === 'e' && currentEpisodes) {
        e.preventDefault();
        e.stopPropagation();
        setEpisodeDrawerOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey, true);
    };
  }, [current, currentEpisodes, goNext, goPrev, minimizeToMiniPlayer, togglePlayPause, tvActive, episodeDrawerOpen, sourceDrawerOpen, toast]);

  // 挂载弹窗内当前视频流（支持多集短剧切换 + HLS 多线程预取 / MP4 Range 并发加速 + 自动代理兜底 + 多源故障自动切换）
  const activeDramaId = current?.id ?? '';
  const nextEpisodeRawUrl =
    currentEpisodes && episodeIndex + 1 < currentEpisodes.length
      ? currentEpisodes[episodeIndex + 1]
      : activeIndex !== null && filteredItems[activeIndex + 1]
        ? filteredItems[activeIndex + 1].episodes?.[0] || filteredItems[activeIndex + 1].videoUrl || ''
        : '';
  const nextPrefetchEpisodeKey =
    currentEpisodes && episodeIndex + 1 < currentEpisodes.length
      ? `short:${activeDramaId}:${episodeIndex + 1}:${selectedSourceIdx}`
      : activeIndex !== null && filteredItems[activeIndex + 1]
        ? `short:${filteredItems[activeIndex + 1].id}:0:0`
        : '';

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeDramaId || !activeVideoUrl) return;

    triedSourcesRef.current.add(selectedSourceIdx);
    streamReadyRef.current = false;
    setPaused(false);
    const rawUrl = activeVideoUrl;
    const proxyOf = (u: string) => buildAccelProxyUrl(u);
    const resolvedStart = resolvePlayableMediaUrl(rawUrl, store.proxyPlayback);
    const startUrl = resolvedStart.url;
    let fallbackTarget: string | null = store.proxyPlayback
      ? null
      : resolvedStart.proxied
        ? rawUrl
        : proxyOf(rawUrl);

    const episodeKey = `short:${activeDramaId}:${episodeIndex}:${selectedSourceIdx}`;
    let activeMountUrl = startUrl;
    let lastPrefetchEnsureAt = 0;

    const ensureNextPrefetch = (currentStreamUrl: string) => {
      if (!nextEpisodeRawUrl || !nextPrefetchEpisodeKey) return;
      if (isNativeDirectMediaUrl(nextEpisodeRawUrl)) return;
      const alignedNext =
        (store.proxyPlayback || currentStreamUrl.startsWith('/api/')) && !nextEpisodeRawUrl.startsWith('/api/')
          ? proxyOf(nextEpisodeRawUrl)
          : nextEpisodeRawUrl;
      getNextEpisodePrefetcher().ensure({
        m3u8Url: alignedNext,
        currentTime: 0,
        episodeKey: nextPrefetchEpisodeKey,
        horizonSeconds: 90,
        concurrency: 2,
        onProgress: (ns) => {
          if (ns.cached >= 1 || ns.state === 'done') {
            setAccelState((prev) => (prev.nextEpisodeReady ? prev : { ...prev, nextEpisodeReady: true }));
          }
        },
      });
    };

    const ensureShortPrefetch = (streamUrl: string, timeSec: number, horizonOverride?: number) => {
      if (!streamUrl || isNativeDirectMediaUrl(streamUrl)) return;
      getVideoPrefetcher().ensure({
        m3u8Url: streamUrl,
        currentTime: timeSec,
        episodeKey,
        horizonSeconds: horizonOverride,
        concurrency: 4,
        onProgress: (stats) => {
          setAccelState((prev) => ({
            ...prev,
            prefetch: stats,
            bufferedAheadSec: measureBufferedAhead(video),
          }));
          if (stats.state === 'done') {
            ensureNextPrefetch(streamUrl);
          }
        },
      });
    };

    const seekSec = initialStartTimeRef.current;
    initialStartTimeRef.current = 0;

    let startupTimer: number | null = null;
    const clearStartupTimer = () => {
      if (startupTimer !== null) {
        window.clearTimeout(startupTimer);
        startupTimer = null;
      }
    };
    const markReady = () => {
      streamReadyRef.current = true;
      setStreamStatusMsg(null);
      clearStartupTimer();
    };

    let lastHudSampleAt = 0;
    const syncBufferHud = (force = false) => {
      const now = Date.now();
      if (!force && now - lastHudSampleAt < 900) return;
      lastHudSampleAt = now;
      const ahead = measureBufferedAhead(video);
      setAccelState((prev) =>
        Math.round(prev.bufferedAheadSec) === Math.round(ahead)
          ? prev
          : { ...prev, bufferedAheadSec: ahead }
      );
    };

    const onPlay = () => setPaused(false);
    const onPlaying = () => {
      setPaused(false);
      markReady();
      getVideoPrefetcher().setThrottled(false);
      getNextEpisodePrefetcher().setThrottled(false);
      syncBufferHud(true);
    };
    const onWaiting = () => {
      getVideoPrefetcher().setThrottled(true);
      getNextEpisodePrefetcher().setThrottled(true);
    };
    const onCanPlay = () => {
      markReady();
      syncBufferHud(true);
    };
    const onPause = () => {
      setPaused(true);
      getVideoPrefetcher().setThrottled(false);
      getNextEpisodePrefetcher().setThrottled(false);
      if (!video.ended) {
        ensureShortPrefetch(activeMountUrl, video.currentTime || 0, 0);
      }
    };
    const onSeeked = () => {
      ensureShortPrefetch(activeMountUrl, video.currentTime || 0);
      syncBufferHud(true);
    };
    const onProgress = () => syncBufferHud(false);
    const onTimeUpdate = () => {
      const cur = video.currentTime || 0;
      currentTimeRef.current = cur;
      if (cur > 0.1) markReady();
      syncBufferHud(false);
      const now = Date.now();
      if (now - lastPrefetchEnsureAt > 18_000) {
        lastPrefetchEnsureAt = now;
        ensureShortPrefetch(activeMountUrl, cur);
      }
    };
    const onLoadedMeta = () => {
      if (seekSec > 1 && Number.isFinite(video.duration) && seekSec < video.duration - 1) {
        try {
          video.currentTime = seekSec;
        } catch { /* 忽略 */ }
      }
    };
    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('progress', onProgress);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('loadedmetadata', onLoadedMeta);

    let mountToken = 0;
    const mount = (srcUrl: string) => {
      const token = ++mountToken;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      getVideoPrefetcher().stop();
      clearStartupTimer();
      activeMountUrl = srcUrl;

      if (altSources.length > 1) {
        startupTimer = window.setTimeout(() => {
          if (!streamReadyRef.current) {
            switchNextRef.current('当前短剧线路超时，已自动切换下一来源');
          }
        }, 7500);
      }

      if (isNativeDirectMediaUrl(srcUrl)) {
        const rangeProxied = srcUrl.startsWith('/api/proxy');
        setAccelState({
          ...DEFAULT_ACCEL_STATE,
          engine: rangeProxied ? 'range-proxy' : 'native-direct',
          threads: rangeProxied ? 4 : 1,
          workerEnabled: false,
        });
        video.src = srcUrl;
        video.load();
        video.play().catch(() => {});
        return;
      }

      // hls.js 体积较大，播放时才加载（进入本页时已提前预热）
      loadHls().then(
        (HlsLib) => {
          if (token === mountToken) mountHls(HlsLib, srcUrl);
        },
        () => {
          if (token === mountToken) setStreamStatusMsg('播放组件加载失败，请检查网络后重试');
        }
      );
    };

    const mountHls = (HlsLib: typeof Hls, srcUrl: string) => {
      if (HlsLib.isSupported()) {
        const fastFail = altSources.length > 1;
        const cacheEnabled = loadCacheSettings().enabled;
        setAccelState({
          ...DEFAULT_ACCEL_STATE,
          engine: cacheEnabled ? 'hls-prefetch' : 'hls-direct',
          threads: cacheEnabled ? 4 : 1,
          workerEnabled: true,
        });
        const hls = new HlsLib({
          enableWorker: true,
          backBufferLength: 45,
          maxBufferLength: cacheEnabled ? 90 : 30,
          maxMaxBufferLength: cacheEnabled ? 300 : 60,
          maxBufferSize: (cacheEnabled ? 60 : 30) * 1000 * 1000,
          fragLoadingMaxRetry: 4,
          startPosition: seekSec > 1 ? seekSec : -1,
          ...(fastFail
            ? {
                manifestLoadPolicy: {
                  default: {
                    maxTimeToFirstByteMs: 5500,
                    maxLoadTimeMs: 8000,
                    timeoutRetry: { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000 },
                    errorRetry: { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000 },
                  },
                },
                keyLoadPolicy: {
                  default: {
                    maxTimeToFirstByteMs: 6000,
                    maxLoadTimeMs: 9000,
                    timeoutRetry: { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000 },
                    errorRetry: { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000 },
                  },
                },
              }
            : null),
          loader: createHlsLoader(HlsLib, {
            blockAd: store.adFilter,
            onProbe: (hit) =>
              setAccelState((prev) => ({
                ...prev,
                cacheHits: prev.cacheHits + (hit ? 1 : 0),
                cacheMisses: prev.cacheMisses + (hit ? 0 : 1),
              })),
          }),
        });
        hlsRef.current = hls;
        hls.loadSource(srcUrl);
        hls.attachMedia(video);
        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => {});
          lastPrefetchEnsureAt = Date.now();
          ensureShortPrefetch(srcUrl, Math.max(0, seekSec));
        });
        hls.on(HlsLib.Events.ERROR, (_e, data) => {
          if (data.fatal && fallbackTarget) {
            const nextUrl = fallbackTarget;
            fallbackTarget = null;
            mount(nextUrl);
          } else if (data.fatal) {
            clearStartupTimer();
            if (!switchNextRef.current('当前短剧线路失败，已自动切换下一来源')) {
              setStreamStatusMsg('当前短剧线路失败，请点击上方「换源」或切换其他短剧');
            }
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        setAccelState({
          ...DEFAULT_ACCEL_STATE,
          engine: 'native-direct',
          threads: 1,
          workerEnabled: false,
        });
        video.src = srcUrl;
        video.load();
        video.play().catch(() => {});
      }
    };

    const onVideoError = () => {
      if (fallbackTarget) {
        const nextUrl = fallbackTarget;
        fallbackTarget = null;
        mount(nextUrl);
        return;
      }
      clearStartupTimer();
      if (!switchNextRef.current('当前短剧线路不可播，已自动切换备用源')) {
        setStreamStatusMsg('当前短剧线路不可播，请点击上方「换源」或切换其他短剧');
      }
    };
    video.addEventListener('error', onVideoError);

    mount(startUrl);
    pokeShortChrome();

    return () => {
      mountToken = -1;
      clearStartupTimer();
      getVideoPrefetcher().stop();
      getNextEpisodePrefetcher().stop();
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('progress', onProgress);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('error', onVideoError);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch { /* 忽略 */ }
    };
  }, [activeDramaId, activeVideoUrl, episodeIndex, nextEpisodeRawUrl, nextPrefetchEpisodeKey, store.proxyPlayback, store.adFilter, altSources.length, selectedSourceIdx, pokeShortChrome]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);

  const handleWheel = (e: React.WheelEvent) => {
    if (episodeDrawerOpen || sourceDrawerOpen) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 380) return;
    if (Math.abs(e.deltaY) < 25) return;
    wheelLockRef.current = now;
    if (e.deltaY > 0) goNext();
    else goPrev();
  };

  const fullWatchHref =
    current && activeVariant?.vodId && activeVariant.sourceKey !== 'custom_short'
      ? buildWatchUrl({
          sourceKey: activeVariant.sourceKey,
          vodId: activeVariant.vodId,
          index: episodeIndex,
          title: current.title,
          sourceUrl: activeVariant.sourceUrl,
        })
      : null;

  const activeCategoryMeta = CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0];

  return (
    <div className="min-h-screen flex flex-col bg-surface">
      <Header showSearch={false} />

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 space-y-5">
        {/* 顶部分类与筛选控制栏 */}
        <section className="rounded-2xl border border-line/70 bg-surface-raised/60 p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-lg font-bold text-content flex items-center gap-2">
                <span>短剧大厅</span>
                <span className="text-xs font-normal text-faint">纯净短剧专区 · 点开即播、支持选集与上下连刷</span>
              </h1>
              <p className="text-xs text-faint mt-0.5">{activeCategoryMeta.desc}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!tvActive && (
              <div className="relative w-44 sm:w-52">
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="筛选当前列表..."
                  className="input h-8 w-full pr-7 text-xs"
                />
                {keyword && (
                  <button
                    type="button"
                    onClick={() => setKeyword('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-faint hover:text-content"
                    aria-label="清空筛选"
                  >
                    <Icon name="close" className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              )}

              {tvActive && (
                <button
                  type="button"
                  data-tv-focus="1"
                  onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-tv-search', { detail: { scope: 'vod' } }))}
                  className="px-4 py-2 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
                >
                  遥控搜片
                </button>
              )}

              <button
                type="button"
                data-tv-focus="1"
                onClick={() => void loadFeed(page >= 6 ? 1 : page + 1, false, { forceNetwork: true })}
                className={cn(
                  'btn-ghost border border-line/70',
                  tvActive ? 'px-4 py-2 text-sm' : 'btn-sm text-xs'
                )}
                title="翻页拉取下一批全新内容"
              >
                换一批
              </button>

              {!tvActive && (
              <button
                type="button"
                onClick={() => setFeedBoxOpen((v) => !v)}
                className={cn(
                  'btn-ghost btn-sm text-xs border border-line/70',
                  feedBoxOpen && 'bg-chip text-content'
                )}
              >
                自定义源
              </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line/50">
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleCategories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategory(c.id)}
                  className={cn(
                    'px-3.5 py-1.5 rounded-xl text-xs font-medium transition-colors',
                    category === c.id
                      ? c.adultOnly
                        ? 'bg-pink-500/20 text-pink-400 border border-pink-500/30 font-semibold'
                        : 'bg-accent text-on-accent shadow-sm'
                      : 'bg-chip text-muted hover:text-content hover:bg-hover'
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
              {cacheNotice === 'refreshing' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 border border-accent/25 px-2 py-0.5 text-xs text-accent">
                  ⚡ 秒开缓存 · 后台更新中…
                </span>
              )}
              {cacheNotice === 'cached' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-xs text-emerald-400">
                  ⚡ 本地已预缓存
                </span>
              )}

              <button
                type="button"
                onClick={() => setSortBySpeed((v) => !v)}
                className={cn(
                  'px-2.5 py-1 rounded-lg border text-xs transition-colors',
                  sortBySpeed
                    ? 'bg-accent/15 border-accent/40 text-accent font-medium'
                    : 'bg-chip/70 border-line text-muted hover:text-content'
                )}
                title="将测速最快的秒开短剧排在最前面"
              >
                ⚡ 最快优先
              </button>

              {probeStats.fast > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyFast((v) => !v)}
                  className={cn(
                    'px-2.5 py-1 rounded-lg border text-xs transition-colors',
                    onlyFast
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400 font-medium'
                      : 'bg-chip/70 border-line text-muted hover:text-content'
                  )}
                  title="仅展示当前已测通的高速秒开短剧"
                >
                  🟢 秒开 {probeStats.fast}
                </button>
              )}

              {isProbing ? (
                <button
                  type="button"
                  onClick={() => {
                    probeCancelledRef.current = true;
                    cancelProbe();
                  }}
                  className="px-2 py-1 rounded-lg border border-line bg-chip text-xs text-amber-400 tabular-nums"
                  title="点击停止后台测速"
                >
                  测速中 {probeProgress?.done ?? 0}/{probeProgress?.total ?? 0}
                </button>
              ) : (
                items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      probeCancelledRef.current = false;
                      const targets = items.map((it) => ({ url: shortProbeUrl(it) })).filter((t) => Boolean(t.url));
                      void probeShorts(targets);
                    }}
                    className="px-2 py-1 rounded-lg border border-line bg-chip/60 text-xs text-muted hover:text-content transition-colors"
                    title="后台自动测速，点击可补测未完成条目"
                  >
                    测速
                  </button>
                )
              )}

              <span className="tabular-nums">共 {filteredItems.length} 条</span>
              {(category !== 'all' || keyword || onlyFast || sortBySpeed) && (
                <button
                  type="button"
                  onClick={() => {
                    setCategory('all');
                    setKeyword('');
                    setOnlyFast(false);
                    setSortBySpeed(false);
                  }}
                  className="text-accent hover:underline"
                >
                  清空筛选
                </button>
              )}
            </div>
          </div>

          {feedBoxOpen && (
            <div className="pt-2 border-t border-line/50 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 text-xs">
              <span className="text-muted shrink-0">自定义短视频 JSON 接口：</span>
              <input
                type="url"
                value={customDraft}
                onChange={(e) => setCustomDraft(e.target.value)}
                placeholder="https://example.com/shorts.json（返回 { list: [{ title, videoUrl, cover }] }）"
                className="input h-8 flex-1 text-xs"
              />
              <button
                type="button"
                className="btn-primary btn-sm shrink-0"
                onClick={() => {
                  const trimmed = customDraft.trim();
                  setCustomFeedUrl(trimmed);
                  try {
                    localStorage.setItem(CUSTOM_FEED_KEY, trimmed);
                  } catch { /* 忽略 */ }
                  setFeedBoxOpen(false);
                  toast(trimmed ? '已保存自定义短视频源' : '已清空自定义短视频源', 'success');
                }}
              >
                保存并刷新
              </button>
            </div>
          )}
        </section>

        {/* 分类浏览海报卡片墙：点任意卡片弹出刷流大窗 */}
        {loading ? (
          <LoadingState label="正在聚合热门短剧..." />
        ) : filteredItems.length === 0 ? (
          <EmptyState
            variant="plain"
            title="当前分区暂无短剧"
            description="可切换上方分区、点击「换一批」，或添加自定义短剧 JSON 源"
          />
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5">
              {filteredItems.map((item, idx) => {
                const probeBadge = formatShortProbeBadge(probeResults.get(shortProbeUrl(item)));
                return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openShortCard(item, idx)}
                  className="group card cv-auto text-left flex flex-col overflow-hidden hover:border-accent/60 transition-[border-color,box-shadow,transform]"
                >
                  <div className={cn('relative aspect-[3/4] w-full overflow-hidden', store.coverAspect === 'original' ? 'bg-black/45' : 'bg-chip')}>
                    {item.cover ? (
                      <SmartImage
                        url={item.cover}
                        mode={store.imageProxyMode}
                        customProxy={store.customImageProxy}
                        alt={item.title}
                        className={cn(
                          'w-full h-full group-hover:scale-105 transition-transform duration-300',
                          store.coverAspect === 'original' ? 'object-contain' : 'object-cover'
                        )}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-faint text-xs">
                        点击播放
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/25" />

                    {item.typeName && (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-sm text-[11px] text-amber-300 font-medium max-w-[70%] truncate">
                        {item.typeName}
                      </span>
                    )}
                    {item.episodeCount && item.episodeCount > 1 && (
                      <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-accent/90 text-on-accent text-[11px] font-semibold">
                        {item.episodeCount}集
                      </span>
                    )}
                    {item.altSources && item.altSources.length > 1 && (
                      <span className="absolute bottom-7 right-2 px-1.5 py-0.5 rounded-md bg-black/70 border border-white/15 text-amber-300 text-[11px] font-medium">
                        {item.altSources.length}源
                      </span>
                    )}

                    {/* 悬停播放按钮 */}
                    <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                      <span className="w-11 h-11 rounded-full bg-accent/90 text-on-accent flex items-center justify-center text-sm shadow-xl">
                        ▶
                      </span>
                    </div>

                    <div className="absolute bottom-2 inset-x-2 text-[11px] text-white/85 truncate">
                      {item.remarks || item.sourceName}
                    </div>
                  </div>

                  <div className="p-2.5 flex-1 flex flex-col justify-between gap-1.5">
                    <p className="text-xs font-semibold text-content line-clamp-2 group-hover:text-accent transition-colors leading-snug">
                      {item.title}
                    </p>
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span className="text-faint truncate min-w-0">{item.sourceName}</span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 shrink-0 rounded-full px-1.5 py-0.5 font-mono tabular-nums border',
                          probeBadge.tone === 'fast'
                            ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                            : probeBadge.tone === 'slow'
                              ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                              : probeBadge.tone === 'bad'
                                ? 'bg-danger/15 text-danger border-danger/30'
                                : 'bg-chip text-faint border-line/60'
                        )}
                      >
                        <span
                          className={cn(
                            'w-1.5 h-1.5 rounded-full',
                            probeBadge.tone === 'fast'
                              ? 'bg-emerald-400'
                              : probeBadge.tone === 'slow'
                                ? 'bg-amber-400'
                                : probeBadge.tone === 'bad'
                                  ? 'bg-danger'
                                  : 'bg-faint/50'
                          )}
                        />
                        {probeBadge.label}
                      </span>
                    </div>
                  </div>
                </button>
                );
              })}
            </div>
            {hasMore && !keyword && (
              <div className="flex justify-center pt-3">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadFeed(page + 1, true)}
                  className="btn-ghost btn-sm border border-line px-6"
                >
                  {loadingMore ? '正在加载更多...' : `加载更多（当前已加载 ${items.length} 条）`}
                </button>
              </div>
            )}
          </>
        )}
      </main>

      <SiteFooter />

      {/* ==================== 弹出式沉浸刷流弹窗（滚轮 / ↑↓ / 触摸上下滑连刷，点别处缩为悬浮小窗） ==================== */}
      {current && (() => {
        const showShortChrome = chromeHover || paused || episodeDrawerOpen || sourceDrawerOpen || accelOpen;
        return (
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={`正在刷看 ${current.title}`}
          className="fixed top-0 right-0 bottom-0 left-0 z-50 flex flex-col items-center justify-center p-2 sm:p-5 bg-black/85 backdrop-blur-md animate-fade-in select-none outline-none"
          onWheel={handleWheel}
          onTouchStart={(e) => {
            pokeShortChrome();
            touchStartYRef.current = e.touches[0]?.clientY ?? null;
          }}
          onTouchEnd={(e) => {
            const start = touchStartYRef.current;
            const end = e.changedTouches[0]?.clientY ?? null;
            touchStartYRef.current = null;
            if (start == null || end == null) return;
            if (start - end > 50) goNext();
            else if (end - start > 50) goPrev();
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              if (tvActive) closeModalCompletely();
              else minimizeToMiniPlayer();
            }
          }}
        >
          <div className="relative h-[84vh] max-h-[800px] w-full max-w-[520px] flex items-center justify-center gap-3">
            {/* 视频主卡 */}
            <div
              onMouseMove={pokeShortChrome}
              onMouseEnter={pokeShortChrome}
              onMouseLeave={() => {
                if (chromeHideTimerRef.current) clearTimeout(chromeHideTimerRef.current);
                if (!paused && !accelOpen && !episodeDrawerOpen && !sourceDrawerOpen) {
                  setChromeHover(false);
                }
              }}
              className="relative w-full h-full rounded-2xl overflow-hidden bg-black border border-white/15 shadow-2xl"
            >
              {/* 顶部悬浮信息与缩小/关闭按钮（播放中无鼠标操作自动隐身，鼠标划过即现） */}
              <div
                className={cn(
                  'absolute top-0 inset-x-0 z-10 flex items-center justify-between gap-2 px-3.5 py-2.5 bg-gradient-to-b from-black/75 to-transparent transition-opacity duration-300',
                  showShortChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
                )}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {activeIndex !== null && (
                    <span className="text-xs text-white/85 tabular-nums shrink-0">
                      {activeIndex + 1} / {filteredItems.length}
                    </span>
                  )}
                  {currentEpisodes && (
                    <button
                      type="button"
                      onClick={() => {
                        setSourceDrawerOpen(false);
                        setEpisodeDrawerOpen((v) => !v);
                      }}
                      className="px-2 py-0.5 rounded-full bg-accent/90 text-on-accent text-xs font-semibold tabular-nums hover:opacity-90 transition-opacity"
                    >
                      第 {episodeIndex + 1}/{currentEpisodes.length} 集 ▾
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEpisodeDrawerOpen(false);
                      setSourceDrawerOpen((v) => !v);
                    }}
                    className={cn(
                      'px-2 py-0.5 rounded-full text-xs font-medium border transition-colors truncate max-w-[130px]',
                      altSources.length > 1
                        ? 'bg-black/55 border-amber-400/50 text-amber-300 hover:bg-amber-500/20'
                        : 'bg-black/45 border-white/15 text-white/80 hover:text-white'
                    )}
                    title={altSources.length > 1 ? `切换来源（共 ${altSources.length} 个可用源）` : '当前短剧来源信息'}
                  >
                    {altSources.length > 1 ? `换源 (${altSources.length}) · ${activeVariant?.sourceName}` : activeVariant?.sourceName}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <PlaybackAccelBadge state={accelState} compact onOpenChange={setAccelOpen} />
                  {!tvActive && (
                    <button
                      type="button"
                      onClick={minimizeToMiniPlayer}
                      className="px-2.5 py-1 rounded-full bg-black/50 hover:bg-black/80 text-white/90 text-xs transition-colors"
                      title="缩小为可拖拽悬浮小窗 (Esc)"
                    >
                      悬浮小窗
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeModalCompletely}
                    className="w-8 h-8 rounded-full bg-black/50 hover:bg-black/80 text-white flex items-center justify-center transition-colors"
                    aria-label="停止并关闭刷流弹窗"
                    title="停止并关闭"
                  >
                    <Icon name="close" className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <video
                ref={videoRef}
                playsInline
                controls
                onEnded={handleVideoEnded}
                className="w-full h-full object-contain"
              />

              {streamStatusMsg && (
                <div className="pointer-events-none absolute top-14 inset-x-4 z-10 flex justify-center">
                  <span className="px-3 py-1 rounded-full bg-black/75 border border-amber-400/40 text-amber-200 text-xs backdrop-blur-sm shadow-lg">
                    {streamStatusMsg}
                  </span>
                </div>
              )}

              {/* 独立中间点击热区：彻底避免 <video controls> 点击画面产生“暂停→立刻恢复播放”双翻转 */}
              <div
                onClick={togglePlayPause}
                className="absolute inset-x-0 top-12 bottom-12 z-[5] cursor-pointer flex items-center justify-center"
                title={paused ? '点击继续播放' : '点击暂停'}
              >
                {paused && (
                  <span className="w-14 h-14 rounded-full bg-black/65 border border-white/25 text-white text-xl flex items-center justify-center shadow-2xl backdrop-blur-sm">
                    ▶
                  </span>
                )}
              </div>

              {/* 多集短剧内嵌选集浮层 */}
              {currentEpisodes && episodeDrawerOpen && (
                <div
                  className="absolute inset-x-0 bottom-0 z-20 max-h-[62%] bg-surface/95 backdrop-blur-md border-t border-line rounded-t-2xl p-4 flex flex-col animate-slide-up"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-content">选集</span>
                      <span className="text-xs text-faint tabular-nums">
                        第 {episodeIndex + 1} / {currentEpisodes.length} 集
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={episodeIndex <= 0}
                        onClick={() => setEpisodeIndex((e) => Math.max(0, e - 1))}
                        className="btn-ghost btn-sm text-xs disabled:opacity-35"
                      >
                        上一集
                      </button>
                      <button
                        type="button"
                        disabled={episodeIndex >= currentEpisodes.length - 1}
                        onClick={() => setEpisodeIndex((e) => Math.min(currentEpisodes.length - 1, e + 1))}
                        className="btn-ghost btn-sm text-xs disabled:opacity-35"
                      >
                        下一集
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          enqueueBatchDownloads(
                            currentEpisodes.map((epUrl, idx) => ({
                              url: epUrl,
                              title: `${current.title} 第${idx + 1}集`,
                              format: 'MP4',
                            }))
                          );
                        }}
                        className="btn-ghost btn-sm text-xs text-accent hover:bg-accent/15"
                        title={`一键将全部 ${currentEpisodes.length} 集加入下载队列`}
                      >
                        全集下载
                      </button>
                      <button
                        type="button"
                        onClick={() => setEpisodeDrawerOpen(false)}
                        className="p-1 rounded-lg text-muted hover:text-content hover:bg-hover"
                        aria-label="收起选集"
                      >
                        <Icon name="close" className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain scrollbar-thin grid grid-cols-5 sm:grid-cols-6 gap-1.5 pr-1">
                    {currentEpisodes.map((_, epIdx) => (
                      <button
                        key={epIdx}
                        type="button"
                        onClick={() => {
                          setEpisodeIndex(epIdx);
                          setEpisodeDrawerOpen(false);
                        }}
                        className={cn(
                          'py-1.5 rounded-lg text-xs font-medium tabular-nums transition-colors',
                          epIdx === episodeIndex
                            ? 'bg-accent text-on-accent shadow-sm'
                            : 'bg-chip text-muted hover:text-content hover:bg-hover'
                        )}
                      >
                        {epIdx + 1}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* 多源短剧换源浮层 */}
              {sourceDrawerOpen && (
                <div
                  className="absolute inset-x-0 bottom-0 z-20 max-h-[62%] bg-surface/95 backdrop-blur-md border-t border-line rounded-t-2xl p-4 flex flex-col animate-slide-up"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-content">切换片源</span>
                      <span className="text-xs text-faint">共 {altSources.length} 个来源</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {altSources.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            const targets = altSources
                              .map((v) => ({ url: v.episodes?.[0] || v.videoUrl }))
                              .filter((t) => Boolean(t.url));
                            void probeShorts(targets);
                          }}
                          className="btn-ghost btn-sm text-xs text-accent"
                        >
                          ⚡ 全部测速
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSourceDrawerOpen(false)}
                        className="p-1 rounded-lg text-muted hover:text-content hover:bg-hover"
                        aria-label="收起换源"
                      >
                        <Icon name="close" className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain scrollbar-thin space-y-1.5 pr-1">
                    {altSources.map((v, sIdx) => {
                      const probeUrl = v.episodes?.[0] || v.videoUrl;
                      const badge = formatShortProbeBadge(probeResults.get(probeUrl));
                      const isActive = sIdx === selectedSourceIdx;
                      return (
                        <button
                          key={`${v.sourceKey}_${v.id}`}
                          type="button"
                          onClick={() => {
                            triedSourcesRef.current.clear();
                            streamReadyRef.current = false;
                            setStreamStatusMsg(null);
                            setSelectedSourceIdx(sIdx);
                            const maxEp = v.episodes && v.episodes.length > 0 ? v.episodes.length - 1 : 0;
                            if (episodeIndex > maxEp) setEpisodeIndex(maxEp);
                            initialStartTimeRef.current = currentTimeRef.current || 0;
                            setSourceDrawerOpen(false);
                            toast(`已切换片源：${v.sourceName}`, 'success');
                          }}
                          className={cn(
                            'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors',
                            isActive
                              ? 'bg-accent/15 border-accent/60 text-content'
                              : 'bg-chip/70 border-line/60 text-muted hover:text-content hover:border-accent/40'
                          )}
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="text-xs font-semibold truncate">{v.sourceName}</span>
                            {v.episodeCount && v.episodeCount > 1 && (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-surface/60 text-faint tabular-nums">
                                {v.episodeCount}集
                              </span>
                            )}
                            {isActive && (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-accent text-on-accent font-medium">
                                当前
                              </span>
                            )}
                          </div>
                          <span
                            className={cn(
                              'shrink-0 text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full border',
                              badge.tone === 'fast'
                                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                : badge.tone === 'slow'
                                  ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                                  : badge.tone === 'bad'
                                    ? 'bg-danger/15 text-danger border-danger/30'
                                    : 'bg-surface/60 text-faint border-line/60'
                            )}
                          >
                            {badge.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 底部标题浮层：贴合底边避免悬空截断，并在播放无鼠标操作时自动隐身 */}
              <div
                className={cn(
                  'pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-4 pt-8 pb-12 transition-opacity duration-300',
                  showShortChrome ? 'opacity-100' : 'opacity-0'
                )}
              >
                <div className="flex items-center gap-1.5 mb-1">
                  {current.typeName && (
                    <span className="px-2 py-0.5 rounded-full bg-accent/25 text-amber-300 text-[11px] font-medium">
                      {current.typeName}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full bg-white/15 text-white/85 text-[11px]">
                    {activeVariant?.sourceName || current.sourceName}
                  </span>
                  {(activeVariant?.episodeCount || current.episodeCount || 0) > 1 && (
                    <span className="px-2 py-0.5 rounded-full bg-white/15 text-white/85 text-[11px]">
                      共 {activeVariant?.episodeCount || current.episodeCount} 集
                    </span>
                  )}
                </div>
                <h2 className="text-sm sm:text-base font-bold text-white line-clamp-2 drop-shadow">
                  {current.title}
                </h2>
                {current.remarks && (
                  <p className="text-xs text-white/75 mt-0.5 truncate">{current.remarks}</p>
                )}
              </div>
            </div>

              {/* 右侧快捷刷流控制栏 */}
            <div className="hidden sm:flex flex-col items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={togglePlayPause}
                className={cn(
                  'w-11 h-11 rounded-full border text-xs font-semibold transition-colors flex items-center justify-center',
                  paused
                    ? 'bg-accent border-accent text-on-accent'
                    : 'bg-surface-raised border-line text-content hover:border-accent hover:text-accent'
                )}
                title={paused ? '继续播放 (Space)' : '暂停 (Space)'}
                aria-label={paused ? '继续播放' : '暂停'}
              >
                {paused ? '▶' : '❚❚'}
              </button>
              <button
                type="button"
                disabled={activeIndex === null || activeIndex <= 0}
                onClick={goPrev}
                className="w-11 h-11 rounded-full bg-surface-raised border border-line text-content hover:border-accent hover:text-accent transition-colors disabled:opacity-35 flex items-center justify-center"
                title="上一条（↑）"
                aria-label="上一条"
              >
                ↑
              </button>
              <button
                type="button"
                onClick={goNext}
                className="w-11 h-11 rounded-full bg-surface-raised border border-line text-content hover:border-accent hover:text-accent transition-colors flex items-center justify-center"
                title="下一条（↓）"
                aria-label="下一条"
              >
                ↓
              </button>
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className="w-11 h-11 rounded-full bg-surface-raised border border-line text-xs text-muted hover:text-content hover:border-accent transition-colors flex items-center justify-center"
                title={muted ? '取消静音 (M)' : '静音 (M)'}
              >
                {muted ? '静音' : '有声'}
              </button>
              {currentEpisodes && (
                <>
                  <button
                    type="button"
                    disabled={episodeIndex <= 0}
                    onClick={() => setEpisodeIndex((ep) => Math.max(0, ep - 1))}
                    className="w-11 h-11 rounded-full bg-surface-raised border border-line text-xs font-medium text-content hover:border-accent hover:text-accent transition-colors disabled:opacity-35 flex items-center justify-center"
                    title="上一集 ( [ 或 Alt+← )"
                    aria-label="上一集"
                  >
                    上集
                  </button>
                  <button
                    type="button"
                    disabled={episodeIndex >= currentEpisodes.length - 1}
                    onClick={() => setEpisodeIndex((ep) => Math.min(currentEpisodes.length - 1, ep + 1))}
                    className="w-11 h-11 rounded-full bg-accent/15 border border-accent/50 text-xs font-semibold text-accent hover:bg-accent hover:text-on-accent transition-colors disabled:opacity-35 flex items-center justify-center"
                    title="下一集 ( ] 或 Alt+→ )"
                    aria-label="下一集"
                  >
                    下集
                  </button>
                  <button
                    type="button"
                    onClick={() => setEpisodeDrawerOpen((v) => !v)}
                    className={cn(
                      'w-11 h-11 rounded-full border text-xs font-semibold transition-colors flex items-center justify-center',
                      episodeDrawerOpen
                        ? 'bg-accent border-accent text-on-accent'
                        : 'bg-surface-raised border-line text-content hover:border-accent hover:text-accent'
                    )}
                    title={`选集（共 ${currentEpisodes.length} 集，快捷键 E）`}
                  >
                    选集
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  enqueueDownload({
                    url: activeVideoUrl || current.videoUrl,
                    title: currentEpisodes ? `${current.title} 第${episodeIndex + 1}集` : current.title,
                    format: 'MP4',
                  });
                }}
                className="w-11 h-11 rounded-full bg-surface-raised border border-line text-muted hover:text-accent hover:border-accent transition-colors flex items-center justify-center"
                title="下载本条视频为 MP4"
                aria-label="下载本条视频"
              >
                <Icon name="download" className="w-4 h-4" />
              </button>
              {fullWatchHref && (
                <Link
                  href={fullWatchHref}
                  className="px-2.5 py-2 rounded-xl bg-accent/15 border border-accent/40 text-accent text-xs font-medium hover:bg-accent hover:text-white transition-colors text-center leading-tight"
                  title="打开点播剧场大窗看全集"
                >
                  看全集
                </Link>
              )}
            </div>
          </div>

          {/* 移动端（<sm）快捷操作栏：避免右侧快捷条在手机端被隐藏后无法切集/看全集/下载 */}
          <div className="sm:hidden flex flex-wrap items-center justify-center gap-2 mt-2 pb-[env(safe-area-inset-bottom)]">
            <button
              type="button"
              disabled={activeIndex === null || activeIndex <= 0}
              onClick={goPrev}
              className="px-3 py-1.5 rounded-full bg-surface-raised border border-line text-xs text-content disabled:opacity-35"
            >
              ↑ 上一条
            </button>
            <button
              type="button"
              onClick={goNext}
              className="px-3 py-1.5 rounded-full bg-surface-raised border border-line text-xs text-content"
            >
              ↓ 下一条
            </button>
            {currentEpisodes && (
              <>
                <button
                  type="button"
                  disabled={episodeIndex <= 0}
                  onClick={() => setEpisodeIndex((ep) => Math.max(0, ep - 1))}
                  className="px-3 py-1.5 rounded-full bg-surface-raised border border-line text-xs text-content disabled:opacity-35"
                >
                  上一集
                </button>
                <button
                  type="button"
                  disabled={episodeIndex >= currentEpisodes.length - 1}
                  onClick={() => setEpisodeIndex((ep) => Math.min(currentEpisodes.length - 1, ep + 1))}
                  className="px-3 py-1.5 rounded-full bg-accent/20 border border-accent/45 text-xs font-medium text-accent disabled:opacity-35"
                >
                  下一集
                </button>
                <button
                  type="button"
                  onClick={() => setEpisodeDrawerOpen((v) => !v)}
                  className={cn(
                    'px-3 py-1.5 rounded-full border text-xs font-medium',
                    episodeDrawerOpen ? 'bg-accent border-accent text-on-accent' : 'bg-surface-raised border-line text-content'
                  )}
                >
                  选集 ({currentEpisodes.length})
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                enqueueDownload({
                  url: activeVideoUrl || current.videoUrl,
                  title: currentEpisodes ? `${current.title} 第${episodeIndex + 1}集` : current.title,
                  format: 'MP4',
                });
              }}
              className="px-3 py-1.5 rounded-full bg-surface-raised border border-line text-xs text-content"
            >
              下载
            </button>
            {fullWatchHref && (
              <Link
                href={fullWatchHref}
                className="px-3 py-1.5 rounded-full bg-accent/20 border border-accent/40 text-accent text-xs font-medium"
              >
                看全集
              </Link>
            )}
          </div>

          {/* 底部键盘快捷键提示条 */}
          {tvActive ? (
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 mt-2.5 text-xs text-white/75">
              <span><kbd className="px-1.5 py-0.5 rounded bg-white/15 text-white font-mono">OK / Enter</kbd> 进入全屏 / 暂停</span>
              <span><kbd className="px-1.5 py-0.5 rounded bg-white/15 text-white font-mono">↑ ↓</kbd> 上/下一部</span>
              <span><kbd className="px-1.5 py-0.5 rounded bg-white/15 text-white font-mono">← →</kbd> {currentEpisodes && currentEpisodes.length > 1 ? '小窗切集 / 全屏快进退' : '快退/快进5s'}</span>
              <span><kbd className="px-1.5 py-0.5 rounded bg-white/15 text-white font-mono">返回 / Esc</kbd> 退全屏 / 双按退出</span>
            </div>
          ) : (
          <div className="hidden sm:flex flex-wrap items-center justify-center gap-x-3 gap-y-1 mt-2.5 text-xs text-white/60">
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">Space</kbd> 暂停/播放</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">← →</kbd> 快退/进5s</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">↑ ↓</kbd> 上/下一部</span>
            {currentEpisodes && (
              <>
                <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">[ ]</kbd> 上/下一集</span>
                <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">E</kbd> 选集</span>
              </>
            )}
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">M</kbd> 静音</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">F</kbd> 全屏</span>
            <span><kbd className="px-1.5 py-0.5 rounded bg-white/10 text-white/85 font-mono">Esc</kbd> 悬浮小窗</span>
          </div>
          )}
        </div>
        );
      })()}
    </div>
  );
}
