'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { episodeList, episodeNavigation } from '@/lib/episode-list';
import { EpisodeFilters } from '@/components/episode-filters';
import { api } from '@/lib/client-api';
// 播放器（artplayer + hls.js）按需加载：拆出独立 chunk，不占首屏 First Load JS
const PlayerShell = dynamic(() => import('@/components/player-shell').then((m) => m.PlayerShell), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center">
      <Spinner size="lg" />
    </div>
  ),
});
import { EmptyState, LoadingState, Spinner } from '@/components/states';
import { SwitchSourceModal } from '@/components/switch-source';
import { InlineSourceSwitcher } from '@/components/inline-source-switcher';
import { SkipMarkPanel } from '@/components/skip-mark-panel';
import { DanmakuOverlay } from '@/components/danmaku-overlay';
import { SmartImage } from '@/components/smart-image';
import type { DanmakuComment, SourceConfig } from '@/lib/types';
import {
  endingTailSeconds,
  skipMarkKey,
  validateSegment,
  withEndingTail,
  type SkipSegment,
} from '@/lib/skip-marks';
import type { PlayerSkipApi } from '@/components/player-shell';
import { useToast } from '@/components/toast';
import {
  DOWNLOADS_UPDATED_EVENT,
  enqueueBatchDownloads,
  enqueueDownload,
} from '@/lib/download-events';
import { Icon } from '@/components/icon';
import { WindowControls } from '@/components/window-controls';
import { useTvMode } from '@/components/tv-shell';
import { useAuth } from '@/components/auth';
import { matchEpisodeIndex } from '@/lib/failover';
import { isSourceDisabled, resolveSource, useAppFields, useAppStore } from '@/lib/store';
import { useMiniPlayerStore } from '@/lib/mini-player';
import {
  appendStandaloneParam,
  closePlayerWindow,
  isDesktopApp,
  isStandalonePopup,
  minimizePlayerWindow,
  openPlayerWindow,
  resizePlayerWindow,
  setPlayerWindowTopmost,
  startNativePopupDrag,
  toggleMaximizePlayerWindow,
  tryOpenDesktopVodWindow,
} from '@/lib/desktop-window';
import { qualityKey } from '@/lib/quality';
import { sortFastVodSources } from '@/lib/latest-aggregate';
import { matchTitleCandidates, pickFastestPlayableCandidate } from '@/lib/source-rank';
import {
  clearProgress,
  progressKeyOf,
  saveProgress,
  updateHistoryProgress,
  upsertHistory,
  db,
  type DownloadStatus,
} from '@/lib/db';
import { buildWatchUrl, cn, formatTime } from '@/lib/utils';

type RightPanelTab = 'episodes' | 'sources' | 'info';
const MAX_AUTO_FAILOVER_HOPS = 4;

/**
 * 点播剧场弹窗页（与直播剧场大窗统一的居中弹窗体验）：
 * - 左右分栏：左侧 16:9 沉浸播放器 + 底部快捷控制栏，右侧 350px 侧栏内嵌「选集 / 换源 / 简介」三栏；
 * - 点击外部遮罩、按 Esc 或点「小窗悬浮」返回来源页并自动转交右下角可拖拽/可缩放悬浮小窗；
 * - 点击右上角 ×「关闭」则彻底停止播放并返回，不弹出小窗。
 */
export default function WatchPage() {
  return (
    <Suspense>
      <WatchContent />
    </Suspense>
  );
}

function WatchContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const store = useAppFields(
    'adFilter',
    'autoSkipSegments',
    'autoplayNext',
    'customAPIs',
    'customImageProxy',
    'danmakuEnabled',
    'danmakuOpacity',
    'envSources',
    'imageProxyMode',
    'miniProgressBar',
    'proxyPlayback',
    'skipMarks',
    'updateSettings',
    'volumeBoost',
  );
  const { canView, checked: authChecked, passwordRequired, settingsOnlyAuth, openLogin, retryStatus } = useAuth();
  const { toast } = useToast();

  const sourceKey = searchParams.get('source') || '';
  const vodId = searchParams.get('id') || '';
  const directUrl = searchParams.get('url') || '';
  const titleParam = searchParams.get('title') || '';
  const indexParam = parseInt(searchParams.get('index') || '0', 10) || 0;
  const triedParam = searchParams.get('tried') || '';
  const triedSourceKeys = useMemo(
    () => new Set(triedParam.split(',').map((s) => s.trim()).filter(Boolean)),
    [triedParam]
  );

  const [rightTab, setRightTab] = useState<RightPanelTab>('episodes');
  const [reversed, setReversed] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [skipPanelOpen, setSkipPanelOpen] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<number[]>([]);
  const [downloadStatuses, setDownloadStatuses] = useState<Record<string, DownloadStatus>>({});
  const [standaloneWin, setStandaloneWin] = useState(false);
  const [miniWindowMode, setMiniWindowMode] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const tvActive = useTvMode();
  const tvBackPressRef = useRef(0);
  const [tvOsd, setTvOsd] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [tvBarVisible, setTvBarVisible] = useState(true);
  const tvOsdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvBarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTvOsd = useCallback((msg: string) => {
    setTvOsd(msg);
    if (tvOsdTimerRef.current) clearTimeout(tvOsdTimerRef.current);
    tvOsdTimerRef.current = setTimeout(() => setTvOsd(''), 2400);
  }, []);

  const pokeTvBar = useCallback((autoHideMs = 4500) => {
    setTvBarVisible(true);
    if (tvBarTimerRef.current) clearTimeout(tvBarTimerRef.current);
    if (autoHideMs > 0) {
      tvBarTimerRef.current = setTimeout(() => {
        if (document.fullscreenElement) {
          const bar = document.querySelector<HTMLElement>('[data-tv-watch-bar="1"]');
          if (!bar?.contains(document.activeElement)) {
            setTvBarVisible(false);
          }
        }
      }, autoHideMs);
    }
  }, []);

  useEffect(() => {
    const onFs = () => {
      const fs = Boolean(document.fullscreenElement);
      setIsFullscreen(fs);
      if (fs) {
        setTvBarVisible(false);
        (document.activeElement as HTMLElement | null)?.blur();
      } else {
        setTvBarVisible(true);
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    if (tvActive) {
      setSidebarOpen(false);
      // 刚进入 TV 播放页时清空残留焦点，保证初始处于「纯观影态」
      (document.activeElement as HTMLElement | null)?.blur();
    }
    return () => {
      if (tvOsdTimerRef.current) clearTimeout(tvOsdTimerRef.current);
      if (tvBarTimerRef.current) clearTimeout(tvBarTimerRef.current);
    };
  }, [tvActive]);
  const [miniHover, setMiniHover] = useState(true);
  const miniHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [failoverState, setFailoverState] = useState<{ status: 'idle' | 'switching' | 'exhausted'; reason?: string }>({
    status: 'idle',
  });
  const failoverInFlightRef = useRef(false);
  const failoverAttemptedKeyRef = useRef('');
  const failoverAbortRef = useRef<AbortController | null>(null);

  const [desktopRedirecting, setDesktopRedirecting] = useState(false);

  useEffect(() => {
    const isPop = isStandalonePopup();
    setStandaloneWin(isPop);
    if (!isPop && isDesktopApp() && typeof window !== 'undefined') {
      setDesktopRedirecting(true);
      suppressMiniOnExitRef.current = true;
      tryOpenDesktopVodWindow(`/watch${window.location.search}`, titleParam || '光影 · LuminaTV 播放器');
      if (window.history.length > 1) router.back();
      else router.replace('/');
      return;
    }
    if (isPop && typeof window !== 'undefined' && window.innerWidth < 860) {
      setSidebarOpen(false);
    }
  }, [router, titleParam]);

  const pokeMiniHover = useCallback(() => {
    setMiniHover(true);
    if (miniHoverTimerRef.current) clearTimeout(miniHoverTimerRef.current);
    miniHoverTimerRef.current = setTimeout(() => setMiniHover(false), 2000);
  }, []);

  useEffect(() => {
    return () => {
      if (miniHoverTimerRef.current) clearTimeout(miniHoverTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const syncDownloads = (rows?: Array<{ url: string; status: DownloadStatus }>) => {
      const map: Record<string, DownloadStatus> = {};
      for (const r of rows ?? []) {
        map[r.url] = r.status;
      }
      setDownloadStatuses(map);
    };
    void db.downloads.toArray().then(syncDownloads);
    const onUpdate = (evt: Event) => {
      const rows = (evt as CustomEvent<Array<{ url: string; status: DownloadStatus }>>).detail;
      if (Array.isArray(rows)) syncDownloads(rows);
      else void db.downloads.toArray().then(syncDownloads);
    };
    window.addEventListener(DOWNLOADS_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(DOWNLOADS_UPDATED_EVENT, onUpdate);
  }, []);

  // 播放器对外暴露的精确时间读取接口（「记录当前」与转小窗用），随播放器卸载置空
  const playerApiRef = useRef<PlayerSkipApi | null>(null);
  // 主动点击右上角 × 关闭时抑制卸载转小窗
  const suppressMiniOnExitRef = useRef(false);
  // 播放框：小屏「跳过标记」抽屉要按它的底边算剩余高度，避免压住画面
  const playerFrameRef = useRef<HTMLDivElement | null>(null);
  const [sheetMaxHeight, setSheetMaxHeight] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!skipPanelOpen) return;
    const measure = () => {
      if (window.matchMedia('(min-width: 1024px)').matches) {
        setSheetMaxHeight(undefined);
        return;
      }
      const box = playerFrameRef.current?.getBoundingClientRect();
      if (!box) {
        setSheetMaxHeight(undefined);
        return;
      }
      const viewport = window.visualViewport?.height ?? window.innerHeight;
      const room = viewport - box.bottom - 12;
      setSheetMaxHeight(Math.round(Math.max(160, Math.min(viewport * 0.6, room))));
    };
    measure();
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, [skipPanelOpen]);

  const isBiliRecap = sourceKey === 'recap_bili';
  const source: SourceConfig | undefined = useMemo(() => {
    if (isBiliRecap) {
      return { key: 'recap_bili', name: '剧集速看', url: '' };
    }
    return resolveSource(store, sourceKey, {
      url: searchParams.get('sourceUrl') || undefined,
      detail: searchParams.get('detail') || undefined,
    });
  }, [isBiliRecap, store, sourceKey, searchParams]);

  // 详情查询：无 id（纯直连链接分享）时跳过
  const detailQuery = useQuery({
    queryKey: ['detail', sourceKey, vodId, source?.url],
    queryFn: ({ signal }) =>
      isBiliRecap ? api.recapDetail(vodId, signal) : api.detail(vodId, source!, signal),
    enabled: Boolean((isBiliRecap || source) && vodId && canView),
    staleTime: 5 * 60_000,
  });

  const episodes = useMemo(() => detailQuery.data?.episodes ?? [], [detailQuery.data]);
  const episodeTitles = useMemo(
    () => detailQuery.data?.episodeTitles ?? [],
    [detailQuery.data]
  );
  const videoInfo = detailQuery.data?.videoInfo;
  const videoTitle = titleParam || videoInfo?.title || '未知视频';

  useEffect(() => {
    setCoverFailed(false);
  }, [videoInfo?.cover]);

  // 当前播放地址：优先取剧集列表中的当前集，其次直连 URL 参数
  const currentUrl = useMemo(() => {
    if (episodes.length > 0) {
      const idx = Math.min(Math.max(indexParam, 0), episodes.length - 1);
      return episodes[idx] || directUrl;
    }
    return directUrl;
  }, [episodes, indexParam, directUrl]);

  const currentIndex = useMemo(() => {
    if (episodes.length > 0) return Math.min(Math.max(indexParam, 0), episodes.length - 1);
    return indexParam;
  }, [episodes, indexParam]);

  const groupKey = JSON.stringify([sourceKey, vodId, source?.url]);
  const [filter, setFilter] = useState(() => ({
    key: groupKey,
    group: searchParams.get('episodeGroup') || '全部',
  }));
  const list = useMemo(
    () => episodeList(isBiliRecap ? undefined : episodeTitles, episodes.length, videoInfo?.typeName),
    [isBiliRecap, episodeTitles, episodes.length, videoInfo?.typeName]
  );
  const { indices, selected, prev, next } = episodeNavigation(
    list, !batchMode && filter.key === groupKey ? filter.group : '全部', currentIndex
  );
  const currentLabel = list.named ? list.labels[currentIndex] : undefined;

  const skipMarkFallback = `${sourceKey}:${vodId || currentUrl}`;
  const markKey = useMemo(
    () => skipMarkKey(videoTitle, skipMarkFallback),
    [videoTitle, skipMarkFallback]
  );
  const skipMark = store.skipMarks[markKey];
  const markedCount = skipMark?.segments.length ?? 0;

  const [pendingStart, setPendingStart] = useState<number | null>(null);
  const [danmakuDraft, setDanmakuDraft] = useState('');
  const [localDanmaku, setLocalDanmaku] = useState<DanmakuComment[]>([]);
  useEffect(() => setPendingStart(null), [sourceKey, vodId, currentIndex]);

  const danmakuQuery = useQuery({
    queryKey: ['danmaku', videoTitle, currentIndex + 1],
    queryFn: async ({ signal }) => {
      const res = await fetch(
        `/api/danmaku?title=${encodeURIComponent(videoTitle)}&ep=${currentIndex + 1}`,
        { signal }
      );
      if (!res.ok) return { comments: [] as DanmakuComment[] };
      return (await res.json()) as { comments: DanmakuComment[]; sourceLabel?: string };
    },
    enabled: Boolean(store.danmakuEnabled && canView && videoTitle && videoTitle !== '未知视频'),
    staleTime: 30 * 60_000,
  });

  const sendDanmaku = () => {
    const text = danmakuDraft.trim().slice(0, 60);
    if (!text) return;
    const t = playerApiRef.current?.getCurrentTime() ?? 0;
    setLocalDanmaku((prev) => [...prev, { time: t, text, color: '#fbbf24', mode: 0 }]);
    setDanmakuDraft('');
  };

  const goEpisode = useCallback(
    (index: number) => {
      const sp = new URLSearchParams(searchParams.toString());
      sp.set('index', String(index));
      sp.set('url', episodes[index] || directUrl);
      sp.delete('position');
      router.replace(`/watch?${sp.toString()}`, { scroll: false });
    },
    [router, searchParams, episodes, directUrl]
  );

  const leaveToPrevious = useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  }, [router]);

  const togglePinned = useCallback(() => {
    setPinned((prev) => {
      const next = !prev;
      setPlayerWindowTopmost(next, 'vod');
      return next;
    });
  }, []);

  const minimizeToFloat = useCallback(() => {
    if (standaloneWin) {
      setMiniWindowMode(true);
      setPinned(true);
      pokeMiniHover();
      resizePlayerWindow({ id: 'vod', width: 420, height: 236, topmost: true, title: videoTitle });
      return;
    }
    suppressMiniOnExitRef.current = false;
    leaveToPrevious();
  }, [standaloneWin, pokeMiniHover, videoTitle, leaveToPrevious]);

  const restoreFromMiniWindow = useCallback(() => {
    setMiniWindowMode(false);
    setPinned(false);
    resizePlayerWindow({ id: 'vod', width: 1180, height: 680, topmost: false, title: videoTitle });
  }, [videoTitle]);

  const popOutStandalone = useCallback(() => {
    const curSec = Math.floor(playerApiRef.current?.getCurrentTime() ?? 0);
    const sp = new URLSearchParams(window.location.search);
    if (curSec > 2) sp.set('position', String(curSec));
    const href = appendStandaloneParam(`/watch?${sp.toString()}`);
    if (openPlayerWindow({ id: 'vod', url: href, title: videoTitle, width: 1180, height: 680, topmost: false })) {
      suppressMiniOnExitRef.current = true;
      leaveToPrevious();
    }
  }, [videoTitle, leaveToPrevious]);

  const openPhoneHandoff = useCallback(async () => {
    const curSec = Math.floor(playerApiRef.current?.getCurrentTime() ?? 0);
    const sp = new URLSearchParams(window.location.search);
    if (curSec > 2) sp.set('position', String(curSec));
    let origin = window.location.origin;
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      try {
        const res = await fetch('/api/lan-info');
        if (res.ok) {
          const info = (await res.json()) as { lanIp?: string | null; port?: string };
          if (info.lanIp) {
            origin = `${window.location.protocol}//${info.lanIp}:${info.port || window.location.port || '2026'}`;
          }
        }
      } catch { /* 忽略 */ }
    }
    setHandoffUrl(`${origin}/watch?${sp.toString()}`);
  }, []);
  const closeAndStop = useCallback(() => {
    suppressMiniOnExitRef.current = true;
    useMiniPlayerStore.getState().closeMiniPlayer('vod');
    if (standaloneWin) {
      closePlayerWindow('vod');
      return;
    }
    leaveToPrevious();
  }, [standaloneWin, leaveToPrevious]);

  // 进度恢复优先级：URL position 参数 > IndexedDB 记录
  const getRestorePosition = useCallback(async () => {
    const urlPos = parseInt(searchParams.get('position') || '0', 10) || 0;
    if (urlPos > 0) return urlPos;
    if (!vodId) return 0;
    const entry = await db.progress.get(progressKeyOf(sourceKey, vodId, currentIndex));
    return entry?.position ?? 0;
  }, [searchParams, sourceKey, vodId, currentIndex]);

  // 写入观看历史
  useEffect(() => {
    if (!canView || !sourceKey || !currentUrl) return;
    const timer = setTimeout(() => {
      upsertHistory({
        sourceKey,
        sourceUrl: source?.url,
        vodId: vodId || currentUrl,
        title: videoTitle,
        pic: detailQuery.data?.videoInfo?.cover,
        episodeIndex: currentIndex,
        totalEpisodes: episodes.length,
        playbackPosition: 0,
        duration: 0,
        timestamp: Date.now(),
      }).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canView, sourceKey, vodId, currentIndex, videoTitle, currentUrl]);

  const handleProgress = useCallback(
    (position: number, duration: number) => {
      if (vodId) {
        saveProgress(sourceKey, vodId, currentIndex, position, duration).catch(() => {});
        updateHistoryProgress(sourceKey, vodId || currentUrl, position, duration).catch(() => {});
      }
    },
    [sourceKey, vodId, currentIndex, currentUrl]
  );

  const autoNextTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestWatchRef = useRef<{
    url: string;
    title: string;
    episodeLabel?: string;
    proxyPlayback: boolean;
    watchHref: string;
  }>({ url: '', title: '', proxyPlayback: false, watchHref: '/watch' });
  latestWatchRef.current = {
    url: currentUrl,
    title: videoTitle,
    episodeLabel: currentLabel || (episodes.length > 1 ? `第 ${currentIndex + 1} 集` : undefined),
    proxyPlayback: store.proxyPlayback,
    watchHref: typeof window !== 'undefined' ? `/watch${window.location.search}` : '/watch',
  };

  useEffect(() => {
    suppressMiniOnExitRef.current = false;
    useMiniPlayerStore.getState().closeMiniPlayer('vod');
    return () => {
      if (autoNextTimer.current) clearTimeout(autoNextTimer.current);
      if (suppressMiniOnExitRef.current || isStandalonePopup()) return;
      const snap = latestWatchRef.current;
      if (!snap.url) return;
      const curTime = playerApiRef.current?.getCurrentTime() ?? 0;
      useMiniPlayerStore.getState().openMiniPlayer({
        mode: 'vod',
        watchHref: snap.watchHref,
        url: snap.url,
        title: snap.title || '正在观看',
        episodeLabel: snap.episodeLabel,
        currentTime: curTime,
        proxyPlayback: snap.proxyPlayback,
      });
    };
  }, []);

  useEffect(() => {
    setFailoverState({ status: 'idle' });
    failoverInFlightRef.current = false;
    failoverAttemptedKeyRef.current = '';
    failoverAbortRef.current?.abort();
    failoverAbortRef.current = null;
  }, [sourceKey, vodId, indexParam]);

  useEffect(() => () => failoverAbortRef.current?.abort(), []);

  const triggerAutoSwitch = useCallback(
    async (reason: string) => {
      const attemptKey = `${sourceKey}:${vodId}:${currentIndex}`;
      if (failoverInFlightRef.current || failoverAttemptedKeyRef.current === attemptKey) return;
      failoverInFlightRef.current = true;
      failoverAttemptedKeyRef.current = attemptKey;

      const snapshot = useAppStore.getState();
      if (sourceKey && vodId) {
        snapshot.setQuality({
          [qualityKey(sourceKey, vodId)]: {
            from: 'probe',
            playable: false,
            error: reason,
            timestamp: Date.now(),
          },
        });
      }

      const normalizedTitle = videoTitle.trim();
      if (!normalizedTitle || normalizedTitle === '未知视频') {
        failoverInFlightRef.current = false;
        setFailoverState({ status: 'exhausted', reason });
        setRightTab('sources');
        return;
      }

      const excluded = new Set(triedSourceKeys);
      if (sourceKey) excluded.add(sourceKey);

      if (triedSourceKeys.size >= MAX_AUTO_FAILOVER_HOPS) {
        failoverInFlightRef.current = false;
        setFailoverState({ status: 'exhausted', reason: '已连续尝试多个来源均不可播' });
        setRightTab('sources');
        toast('已连续尝试多个来源均不可播，请在右侧手动选择或重测', 'warning');
        return;
      }

      const seenKeys = new Set<string>();
      const eligibleSources: SourceConfig[] = [];
      for (const key of snapshot.selectedKeys) {
        if (seenKeys.has(key) || excluded.has(key)) continue;
        const src = resolveSource(snapshot, key);
        if (!src || isSourceDisabled(snapshot, src.key)) continue;
        if (snapshot.yellowFilter && src.isAdult) continue;
        seenKeys.add(key);
        eligibleSources.push(src);
      }

      if (eligibleSources.length === 0) {
        failoverInFlightRef.current = false;
        setFailoverState({ status: 'exhausted', reason: '暂无其他备用源' });
        setRightTab('sources');
        toast('暂无其他备用视频源，可在右侧查看状态', 'error');
        return;
      }

      // 优先取健康且历史响应最快的 15 个备用源并发检索，避免 30+ 慢源拖慢故障切换
      const fastEligibleSources = sortFastVodSources(eligibleSources, snapshot.sourceHealth).slice(0, 15);

      failoverAbortRef.current?.abort();
      const controller = new AbortController();
      failoverAbortRef.current = controller;
      setFailoverState({ status: 'switching', reason });

      try {
        const { list } = await api.search(normalizedTitle, fastEligibleSources, snapshot.yellowFilter, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        const candidates = matchTitleCandidates(list, fastEligibleSources, normalizedTitle, excluded);
        if (candidates.length === 0) {
          setFailoverState({ status: 'exhausted', reason: '其他源站未收录同名资源' });
          setRightTab('sources');
          toast('其他源站暂未搜到同名可播资源', 'error');
          return;
        }

        const { winner, results } = await pickFastestPlayableCandidate(candidates, {
          qualities: useAppStore.getState().qualityMap,
          sourceHealth: useAppStore.getState().sourceHealth,
          excludeSourceKeys: excluded,
          probeStream: api.qualityProbeStream,
          onEntries: (entries) => useAppStore.getState().setQuality(entries),
          timeoutMs: 6500,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        // 校验最优候选详情页是否确实存在对应集数，若空则从剩余未报错候选中顺延一次
        const fallbackPool = [
          ...(winner ? [winner] : []),
          ...candidates.filter((c) => {
            if (winner && c.source.key === winner.source.key && c.vodId === winner.vodId) return false;
            const r = results.find((x) => x.sourceKey === c.source.key && x.vodId === c.vodId);
            return !r || (!r.error && r.playable !== false);
          }),
        ].slice(0, 3);

        let chosen: { source: SourceConfig; vodId: string; title?: string; episodeIndex: number } | null = null;
        for (const cand of fallbackPool) {
          try {
            const detail = await api.detail(cand.vodId, cand.source, controller.signal);
            const targetIdx = matchEpisodeIndex(currentIndex, detail.episodes.length);
            if (targetIdx !== null) {
              chosen = {
                source: cand.source,
                vodId: cand.vodId,
                title: cand.item?.name || normalizedTitle,
                episodeIndex: targetIdx,
              };
              break;
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
          }
        }

        if (!chosen) {
          setFailoverState({ status: 'exhausted', reason: `候选源均没有可播放的第 ${currentIndex + 1} 集` });
          setRightTab('sources');
          toast('所有候选来源均暂不可播，可在右侧列表中点击重试', 'error');
          return;
        }

        const curSec = Math.floor(playerApiRef.current?.getCurrentTime() ?? 0);
        const nextTried = [...excluded].join(',');
        const href = buildWatchUrl({
          sourceKey: chosen.source.key,
          vodId: chosen.vodId,
          index: chosen.episodeIndex,
          title: chosen.title,
          sourceUrl: chosen.source.url,
          detail: chosen.source.detail,
          tried: nextTried,
        });
        const keepPosition = chosen.episodeIndex === currentIndex && curSec > 2;
        const targetHref = keepPosition ? `${href}&position=${curSec}` : href;
        toast(`当前源不可播，已自动切换更快可用源：${chosen.source.name}`, 'success');
        router.replace(targetHref, { scroll: false });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setFailoverState({ status: 'exhausted', reason: err instanceof Error ? err.message : '自动换源失败' });
        setRightTab('sources');
        toast('自动切换视频源失败，请在右侧手动选择', 'error');
      } finally {
        if (failoverAbortRef.current === controller) failoverAbortRef.current = null;
        failoverInFlightRef.current = false;
      }
    },
    [sourceKey, vodId, currentIndex, videoTitle, triedSourceKeys, router, toast]
  );

  // 详情接口明确失败或无剧集且当前无直连播放地址时自动查找更快可用源
  useEffect(() => {
    if (!canView || !source || !vodId || currentUrl) return;
    if (detailQuery.isLoading) return;
    if (detailQuery.isError || detailQuery.data?.episodes.length === 0) {
      void triggerAutoSwitch(detailQuery.isError ? '详情接口请求失败' : '当前源无播放剧集');
    }
  }, [canView, source, vodId, currentUrl, detailQuery.isLoading, detailQuery.isError, detailQuery.data?.episodes.length, triggerAutoSwitch]);

  const handleEnded = useCallback(() => {
    if (vodId) clearProgress(sourceKey, vodId, currentIndex).catch(() => {});
    if (store.autoplayNext && next >= 0) {
      autoNextTimer.current = setTimeout(() => goEpisode(next), 800);
    }
  }, [store.autoplayNext, currentIndex, next, goEpisode, sourceKey, vodId]);

  const handleRecordSegment = useCallback(
    (raw: SkipSegment) => {
      const duration = playerApiRef.current?.getDuration() ?? 0;
      const existing = useAppStore.getState().skipMarks[markKey]?.segments ?? [];
      const segment = withEndingTail(raw, duration);
      const error = validateSegment(segment, duration, existing);
      if (error) {
        toast(error, 'error');
        return;
      }
      useAppStore.getState().setSkipMark(markKey, [...existing, segment]);
      const label =
        segment.type === 'opening' ? '片头结束' : segment.type === 'ending' ? '片尾开始' : '中段片段';
      const tail = endingTailSeconds(segment);
      const hint =
        segment.type === 'middle'
          ? useAppStore.getState().autoSkipSegments
            ? '，命中时将自动跳过'
            : '，命中时显示跳过按钮'
          : segment.type === 'ending' && tail !== null
            ? `，最后 ${formatTime(tail)} 会被跳过（各集按本集时长倒算起点）`
            : '';
      toast(`已记录${label}${hint}`, 'success');
    },
    [markKey, toast]
  );

  // 键盘快捷键：TV 模式走捕获阶段 3 状态互斥机（纯观影态 / 底部遥控栏态 / 右侧抽屉态），彻底隔离冲突
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const inInput =
        activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable);

      if (tvActive && !inInput && !switchOpen && !skipPanelOpen) {
        const barEl = document.querySelector<HTMLElement>('[data-tv-watch-bar="1"]');
        const asideEl = document.querySelector<HTMLElement>('[data-tv-watch-aside="1"]');
        const inSidebar = Boolean(asideEl && activeEl && asideEl.contains(activeEl));
        const inBottomBar = Boolean(barEl && activeEl && barEl.contains(activeEl));

        // ── 状态 C：右侧选集 / 换源抽屉已打开 ──
        if (sidebarOpen) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setSidebarOpen(false);
            (document.activeElement as HTMLElement | null)?.blur();
            return;
          }
          if (!inSidebar && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            const firstItem = asideEl?.querySelector<HTMLElement>('button:not([disabled])');
            if (firstItem) {
              e.preventDefault();
              e.stopPropagation();
              firstItem.focus();
            }
          }
          return;
        }

        // ── 状态 B：底部遥控菜单栏已聚焦 ──
        if (inBottomBar && barEl) {
          const btns = Array.from(barEl.querySelectorAll<HTMLElement>('button[data-tv-focus="1"]:not([disabled])'));
          const idx = btns.indexOf(activeEl as HTMLElement);
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            e.stopPropagation();
            const prev = btns[(idx - 1 + btns.length) % btns.length];
            prev?.focus();
            pokeTvBar();
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            e.stopPropagation();
            const next = btns[(idx + 1) % btns.length];
            next?.focus();
            pokeTvBar();
            return;
          }
          if (e.key === 'ArrowUp' || e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            (document.activeElement as HTMLElement | null)?.blur();
            if (document.fullscreenElement) setTvBarVisible(false);
            return;
          }
          if (e.key === 'Enter') {
            e.stopPropagation();
            return;
          }
          return;
        }

        // ── 状态 A：纯观影态（画面焦点） ──
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          setTvBarVisible(true);
          setTimeout(() => {
            const b = document.querySelector<HTMLElement>('[data-tv-watch-bar="1"] button[data-tv-focus="1"]');
            b?.focus();
          }, 20);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          setRightTab('episodes');
          setSidebarOpen(true);
          showTvOsd('选集列表 · 按返回收起');
          setTimeout(() => {
            const aside = document.querySelector<HTMLElement>('[data-tv-watch-aside="1"]');
            const btn = aside?.querySelector<HTMLElement>('button:not([disabled])');
            btn?.focus();
          }, 40);
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const apiRef = playerApiRef.current;
          if (apiRef) {
            e.preventDefault();
            e.stopPropagation();
            const delta = e.key === 'ArrowRight' ? 15 : -15;
            const cur = apiRef.getCurrentTime();
            const dur = apiRef.getDuration();
            const target = Math.max(0, dur > 0 ? Math.min(dur - 1, cur + delta) : cur + delta);
            apiRef.seek(target);
            showTvOsd(`${delta > 0 ? '快进 15 秒' : '快退 15 秒'} · ${formatTime(target)}${dur > 0 ? ` / ${formatTime(dur)}` : ''}`);
          }
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (!document.fullscreenElement && typeof document.documentElement.requestFullscreen === 'function') {
            void document.documentElement
              .requestFullscreen()
              .then(() => showTvOsd('已进入全屏 · OK 暂停/继续 · ↓ 菜单 · 返回退出全屏'))
              .catch(() => {
                const pausedNow = playerApiRef.current?.togglePlay();
                showTvOsd(pausedNow ? '已暂停 · 按 OK 继续' : '继续播放');
              });
          } else {
            const pausedNow = playerApiRef.current?.togglePlay();
            showTvOsd(pausedNow ? '已暂停 · 按 OK 继续' : '继续播放');
          }
          return;
        }
        if (e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          e.stopPropagation();
          const pausedNow = playerApiRef.current?.togglePlay();
          showTvOsd(pausedNow ? '已暂停' : '继续播放');
          return;
        }
        if (e.key === 'f' || e.key === 'F') {
          e.preventDefault();
          e.stopPropagation();
          if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
          } else {
            void document.documentElement.requestFullscreen?.().catch(() => {});
          }
          return;
        }
        if (e.key === 'Escape') {
          if (document.fullscreenElement) return;
          e.preventDefault();
          e.stopPropagation();
          const now = Date.now();
          if (now - tvBackPressRef.current < 2500) {
            closeAndStop();
          } else {
            tvBackPressRef.current = now;
            toast('再按一次返回键退出播放', 'info');
          }
          return;
        }
      }

      if (e.key === 'Escape' && !switchOpen && !skipPanelOpen) {
        if (document.fullscreenElement) return;
        e.preventDefault();
        minimizeToFloat();
        return;
      }
      if (!e.altKey) return;
      if (e.key === 'ArrowLeft' && prev >= 0) {
        e.preventDefault();
        goEpisode(prev);
      } else if (e.key === 'ArrowRight' && next >= 0) {
        e.preventDefault();
        goEpisode(next);
      }
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [prev, next, goEpisode, minimizeToFloat, switchOpen, skipPanelOpen, tvActive, sidebarOpen, closeAndStop, toast, showTvOsd, pokeTvBar]);

  const orderedEpisodes = reversed ? [...indices].reverse() : indices;

  if (!canView) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-black/85 px-4 text-center">
        <p className="text-faint text-sm">
          {authChecked
            ? passwordRequired && !settingsOnlyAuth
              ? '需要登录验证后观看'
              : '连接本地服务超时，请点击重试'
            : '正在连接播放器服务...'}
        </p>
        {authChecked && (
          <div className="flex items-center gap-2">
            {passwordRequired && !settingsOnlyAuth ? (
              <button type="button" onClick={() => openLogin()} className="btn-primary btn-sm">
                立即验证
              </button>
            ) : (
              <button type="button" onClick={retryStatus} className="btn-primary btn-sm">
                重试连接
              </button>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-ghost btn-sm"
            >
              刷新页面
            </button>
          </div>
        )}
      </div>
    );
  }

  if (desktopRedirecting) {
    return null;
  }

  if (!source && !directUrl) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
        <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-center shadow-2xl">
          <h1 className="text-content font-semibold mb-2">点播源不存在</h1>
          <p className="text-sm text-muted mb-5">
            该视频来自点播源「{sourceKey}」，但它可能已被删除。请在设置中重新添加后重试。
          </p>
          <Link href="/" className="btn-primary">返回首页</Link>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal={!standaloneWin}
      aria-label={`正在播放 ${videoTitle}`}
      className={cn(
        'outline-none focus:outline-none',
        standaloneWin || tvActive
          ? 'fixed top-0 right-0 bottom-0 left-0 w-screen h-screen z-50 flex flex-col bg-black overflow-hidden'
          : 'fixed top-0 right-0 bottom-0 left-0 z-50 flex items-center justify-center p-2 sm:p-4 lg:p-6 bg-black/82 backdrop-blur-md animate-fade-in'
      )}
      onClick={(e) => {
        if (!standaloneWin && !tvActive && e.target === e.currentTarget) {
          minimizeToFloat();
        }
      }}
    >
      {tvActive && tvOsd && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed top-7 left-1/2 -translate-x-1/2 z-[70] px-5 py-2.5 rounded-2xl bg-black/80 border border-accent/60 text-white text-base font-semibold shadow-2xl backdrop-blur-md"
        >
          {tvOsd}
        </div>
      )}
      {/* 居中点播剧场大窗 / 桌面端无头独立窗口（支持大窗 ↔ 置顶小窗无缝切换） */}
      <div
        className={cn(
          'flex flex-col bg-surface overflow-hidden overscroll-contain',
          standaloneWin || tvActive
            ? 'w-full h-full rounded-none border-0'
            : 'w-full max-w-[1320px] max-h-[94vh] rounded-2xl border border-line/80 shadow-2xl'
        )}
      >
        {/* 顶部剧场控制栏（独立无头窗口支持按住空白处拖动与双击最大化；小窗模式下隐藏） */}
        <header
          onPointerDown={(e) => {
            if (!standaloneWin) return;
            if ((e.target as HTMLElement).closest('button, a, input')) return;
            if (e.button === 0) startNativePopupDrag('vod');
          }}
          onDoubleClick={(e) => {
            if (!standaloneWin) return;
            if ((e.target as HTMLElement).closest('button, a, input')) return;
            toggleMaximizePlayerWindow('vod');
          }}
          className={cn(
            'shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-b border-line bg-surface-raised select-none',
            standaloneWin && 'cursor-grab active:cursor-grabbing',
            (miniWindowMode || tvActive) && 'hidden'
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-accent shrink-0 shadow-[0_0_8px_rgba(245,158,11,0.6)]" aria-hidden />
            <h1 className="text-sm sm:text-base font-bold text-content truncate" title={videoTitle}>
              {videoTitle}
            </h1>
            {source?.name && (
              <span className="hidden sm:inline-flex tag bg-chip text-muted shrink-0">
                {source.name}
              </span>
            )}
            {episodes.length > 0 && (
              <span title={currentLabel} className="tag bg-accent/15 text-accent max-w-[32vw] truncate tabular-nums">
                {currentLabel || (episodes.length > 1 ? `第 ${currentIndex + 1}/${episodes.length} 集` : '正片')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {episodes.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={prev < 0}
                  onClick={() => goEpisode(prev)}
                  className="inline-flex btn-ghost btn-sm text-xs sm:text-xs !px-2 disabled:opacity-40"
                  title="上一集（Alt+←）"
                >
                  上集
                </button>
                <button
                  type="button"
                  disabled={next < 0}
                  onClick={() => goEpisode(next)}
                  className="inline-flex btn-ghost btn-sm text-xs sm:text-xs !px-2 disabled:opacity-40"
                  title="下一集（Alt+→）"
                >
                  下集
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void openPhoneHandoff()}
              className="hidden sm:inline-flex btn-ghost btn-sm text-xs"
              title="生成局域网二维码，手机扫码直接从当前秒数接着看"
            >
              扫码续播
            </button>

            {standaloneWin && (
              <>
                <button
                  type="button"
                  onClick={() => setSidebarOpen((v) => !v)}
                  className={cn(
                    'btn-ghost btn-sm text-xs !px-2',
                    sidebarOpen && 'bg-chip text-content'
                  )}
                  title={sidebarOpen ? '收起右侧选集/换源栏' : '展开右侧选集/换源栏'}
                >
                  选集栏
                </button>
                <button
                  type="button"
                  onClick={togglePinned}
                  className={cn(
                    'btn-ghost btn-sm text-xs !px-2',
                    pinned && 'bg-accent/20 text-accent font-medium'
                  )}
                  title={pinned ? '取消窗口置顶' : '窗口置顶显示'}
                >
                  {pinned ? '已置顶' : '置顶'}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={minimizeToFloat}
              className="btn-ghost btn-sm text-xs !px-2"
              title={standaloneWin ? '切换为精简小窗（摸鱼小窗），可自由拖动缩放与置顶' : '缩小为右下角悬浮小窗（可拖拽、缩放，且与直播小窗互不覆盖）'}
            >
              {standaloneWin ? '摸鱼小窗' : '小窗悬浮'}
            </button>

            {!standaloneWin && (
              <button
                type="button"
                onClick={popOutStandalone}
                className="hidden sm:inline-flex btn-ghost btn-sm text-xs !px-2"
                title="弹出无头独立播放窗口（关闭主界面不中断播放）"
              >
                独立窗口
              </button>
            )}

            <button
              type="button"
              className="btn-ghost btn-sm text-xs !px-2"
              title="下载本集为 MP4"
              onClick={() => {
                if (!currentUrl) return;
                enqueueDownload({
                  url: currentUrl,
                  title: `${videoTitle}${episodes.length > 1 ? ` 第${currentIndex + 1}集` : ''}`,
                  format: 'MP4',
                });
              }}
            >
              <Icon name="download" className="w-4 h-4 sm:hidden" />
              <span className="hidden sm:inline">下载</span>
            </button>

            {standaloneWin ? (
              <>
                <span className="mx-0.5 h-4 w-px bg-line/70" aria-hidden />
                <WindowControls
                  onMinimize={() => minimizePlayerWindow('vod')}
                  onMaximize={() => toggleMaximizePlayerWindow('vod')}
                  onClose={closeAndStop}
                />
              </>
            ) : (
              <button
                type="button"
                onClick={closeAndStop}
                aria-label="关闭播放器"
                title="停止播放并关闭"
                className="rounded-lg p-1.5 text-muted hover:text-content hover:bg-hover transition-colors"
              >
                <Icon name="close" className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        {/* 主体区：独立窗口下播放器始终 flex-1 完整铺满可见高度不被裁切，右侧栏可折叠 */}
        <div
          className={cn(
            'flex-1 min-h-0',
            miniWindowMode
              ? 'flex flex-col overflow-hidden bg-black'
              : standaloneWin || tvActive
                ? 'flex flex-row overflow-hidden bg-black'
                : 'grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_350px] overflow-y-auto lg:overflow-hidden scrollbar-thin'
          )}
        >
          {/* 左侧主播放区 */}
          <div
            className={cn(
              'flex flex-col min-w-0',
              miniWindowMode || standaloneWin || tvActive
                ? 'flex-1 min-h-0 h-full overflow-hidden bg-black'
                : 'bg-black/20 lg:overflow-y-auto scrollbar-thin'
            )}
          >
            <div
              ref={playerFrameRef}
              onMouseMove={miniWindowMode ? pokeMiniHover : undefined}
              onMouseEnter={miniWindowMode ? () => setMiniHover(true) : undefined}
              onMouseLeave={miniWindowMode ? () => setMiniHover(false) : undefined}
              className={cn(
                'relative w-full bg-black overflow-hidden',
                miniWindowMode || standaloneWin || tvActive ? 'flex-1 min-h-0' : 'aspect-video shrink-0'
              )}
            >
              {miniWindowMode && (
                <div
                  onPointerDown={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    if (e.button === 0) startNativePopupDrag('vod');
                  }}
                  onDoubleClick={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    restoreFromMiniWindow();
                  }}
                  className={cn(
                    'absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-2 px-2.5 py-1.5 bg-gradient-to-b from-black/85 via-black/50 to-transparent cursor-grab active:cursor-grabbing select-none transition-opacity duration-150',
                    miniHover ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  )}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="shrink-0 px-1.5 py-0.5 rounded text-[11px] font-semibold bg-accent text-on-accent">
                      摸鱼小窗
                    </span>
                    <span className="text-xs font-medium text-white truncate">{videoTitle}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={togglePinned}
                      className={cn(
                        'px-1.5 py-0.5 rounded text-xs transition-colors',
                        pinned ? 'bg-accent text-on-accent font-medium' : 'bg-white/15 hover:bg-white/25 text-white'
                      )}
                      title={pinned ? '取消置顶' : '置顶'}
                    >
                      {pinned ? '已置顶' : '置顶'}
                    </button>
                    <button
                      type="button"
                      onClick={restoreFromMiniWindow}
                      className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-accent text-xs text-white"
                      title="恢复剧场大窗"
                    >
                      恢复大窗
                    </button>
                    <button
                      type="button"
                      onClick={closeAndStop}
                      className="p-1 rounded bg-white/15 hover:bg-danger-solid text-white"
                      title="关闭播放器"
                      aria-label="关闭播放器"
                    >
                      <Icon name="close" className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
              {currentUrl ? (
                <>
                  <PlayerShell
                    url={currentUrl}
                    title={videoTitle}
                    adFilter={store.adFilter}
                    autoplayNext={store.autoplayNext}
                    skipMark={skipMark}
                    autoSkipSegments={store.autoSkipSegments}
                    volumeBoost={store.volumeBoost}
                    miniProgressBar={store.miniProgressBar}
                    proxyPlayback={store.proxyPlayback}
                    pendingStart={pendingStart}
                    onPendingStart={setPendingStart}
                    onPlayerApi={(api) => { playerApiRef.current = api; }}
                    onRecordSegment={handleRecordSegment}
                    onRequestSwitchSource={(reason) => void triggerAutoSwitch(reason)}
                    onPlayable={() => {
                      if (!sourceKey || !vodId) return;
                      const prev = useAppStore.getState().qualityMap[qualityKey(sourceKey, vodId)];
                      useAppStore.getState().setQuality({
                        [qualityKey(sourceKey, vodId)]: {
                          height: prev?.height,
                          from: prev?.from ?? 'probe',
                          playable: true,
                          ms: prev?.ms,
                          timestamp: Date.now(),
                        },
                      });
                    }}
                    episodeKey={`${sourceKey}:${vodId}:${currentIndex}`}
                    nextUrl={next >= 0 ? episodes[next] : undefined}
                    nextEpisodeKey={next >= 0 ? `${sourceKey}:${vodId}:${next}` : undefined}
                    getRestorePosition={getRestorePosition}
                    onTimeUpdate={handleProgress}
                    onPause={handleProgress}
                    onEnded={handleEnded}
                    hasPrevEpisode={prev >= 0}
                    hasNextEpisode={episodes.length > 0 && next >= 0}
                    onPrevEpisode={() => goEpisode(prev)}
                    onNextEpisode={() => goEpisode(next)}
                    onQuality={(height) => {
                      if (!sourceKey || !vodId) return;
                      useAppStore.getState().setQuality({
                        [qualityKey(sourceKey, vodId)]: { height, from: 'play', playable: true, timestamp: Date.now() },
                      });
                    }}
                  />
                  <DanmakuOverlay
                    enabled={store.danmakuEnabled}
                    opacity={store.danmakuOpacity}
                    comments={danmakuQuery.data?.comments ?? []}
                    localQueue={localDanmaku}
                    getClock={() => playerApiRef.current}
                  />
                  {failoverState.status !== 'idle' && (
                    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/80 px-4 text-center backdrop-blur-sm">
                      {failoverState.status === 'switching' ? (
                        <>
                          <Spinner size="lg" />
                          <p className="text-sm font-medium text-white">
                            当前源不可播{failoverState.reason ? `（${failoverState.reason}）` : ''}，正在自动测速并切换最快可用源...
                          </p>
                          <button
                            type="button"
                            className="btn-ghost btn-sm text-xs text-white/80 hover:text-white"
                            onClick={() => {
                              failoverAbortRef.current?.abort();
                              setFailoverState({ status: 'exhausted', reason: '已手动取消自动切换' });
                              setRightTab('sources');
                            }}
                          >
                            改为手动选源
                          </button>
                        </>
                      ) : (
                        <>
                          <p className="text-sm text-danger">
                            {failoverState.reason || '当前视频源不可播，暂未找到可用替代源'}
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              className="btn-primary btn-sm"
                              onClick={() => {
                                failoverAttemptedKeyRef.current = '';
                                void triggerAutoSwitch('手动重试自动换源');
                              }}
                            >
                              重试优选可用源
                            </button>
                            <button
                              type="button"
                              className="btn-ghost btn-sm text-white/90"
                              onClick={() => setRightTab('sources')}
                            >
                              去右侧换源
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  {detailQuery.isLoading || failoverState.status === 'switching' ? (
                    <div className="flex flex-col items-center gap-2 px-4 text-center">
                      <Spinner size="lg" />
                      {failoverState.status === 'switching' && (
                        <p className="text-xs text-faint">正在自动查找最快可用视频源...</p>
                      )}
                    </div>
                  ) : (
                    <div className="text-center px-4">
                      <p className="text-faint text-sm mb-3">
                        {failoverState.reason ||
                          (detailQuery.isError ? '视频加载失败，可直接在右侧切换其他资源' : '无可用播放地址')}
                      </p>
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        onClick={() => setRightTab('sources')}
                      >
                        去右侧换源
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 播放器下方精简控制栏：TV 模式显示专属遥控器快捷条，PC 模式保留完整功能条 */}
            {tvActive ? (
              <div
                data-tv-watch-bar="1"
                className={cn(
                  'shrink-0 px-5 py-2.5 border-t border-white/10 bg-black/90 flex flex-wrap items-center justify-between gap-3 transition-all',
                  isFullscreen && !tvBarVisible && 'hidden',
                  isFullscreen && tvBarVisible && 'fixed bottom-0 inset-x-0 z-[65] backdrop-blur-md bg-black/85'
                )}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
                  <span className="text-sm font-semibold text-white truncate max-w-[300px]">{videoTitle}</span>
                  {source?.name && (
                    <span className="text-xs px-2 py-0.5 rounded bg-white/10 text-white/75 shrink-0">
                      {source.name}
                    </span>
                  )}
                  {episodes.length > 1 && (
                    <span className="text-xs text-accent shrink-0 tabular-nums">
                      {currentLabel || `第 ${currentIndex + 1}/${episodes.length} 集`}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-tv-focus="1"
                    onClick={() => {
                      const pausedNow = playerApiRef.current?.togglePlay();
                      showTvOsd(pausedNow ? '已暂停' : '继续播放');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium"
                  >
                    暂停/播放
                  </button>
                  <button
                    type="button"
                    data-tv-focus="1"
                    onClick={() => {
                      if (document.fullscreenElement) {
                        void document.exitFullscreen().catch(() => {});
                      } else {
                        void document.documentElement.requestFullscreen?.().catch(() => {});
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-accent text-on-accent text-xs font-semibold"
                  >
                    {isFullscreen ? '退出全屏' : '进入全屏'}
                  </button>
                  <button
                    type="button"
                    data-tv-focus="1"
                    onClick={() => {
                      setRightTab('episodes');
                      setSidebarOpen((v) => (rightTab === 'episodes' ? !v : true));
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium"
                  >
                    选集
                  </button>
                  <button
                    type="button"
                    data-tv-focus="1"
                    onClick={() => {
                      setRightTab('sources');
                      setSidebarOpen((v) => (rightTab === 'sources' ? !v : true));
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium"
                  >
                    换源
                  </button>
                  <button
                    type="button"
                    data-tv-focus="1"
                    onClick={closeAndStop}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-danger-solid text-white text-xs font-medium"
                  >
                    退出播放
                  </button>
                </div>
                <span className="hidden lg:inline text-xs text-white/60">
                  OK 全屏/暂停 · ←/→ ±15s · ↓ 选底部按钮 · ↑ 选集 · 返回退出
                </span>
              </div>
            ) : (
            <div className={cn('shrink-0 px-4 py-2.5 border-t border-line/60 bg-surface-raised/60 flex flex-wrap items-center gap-2.5', miniWindowMode && 'hidden')}>
              <button
                type="button"
                className={cn('btn-ghost btn-sm text-xs', skipPanelOpen && 'bg-chip text-content')}
                aria-expanded={skipPanelOpen}
                aria-haspopup="dialog"
                onClick={() => setSkipPanelOpen((v) => !v)}
                title={
                  markedCount > 0
                    ? `本剧已标记 ${markedCount} 段${skipMark?.enabled === false ? '（本剧跳过已关闭）' : ''}`
                    : '标记片头 / 中段 / 片尾，供本剧各集自动跳过'
                }
              >
                跳过标记{markedCount > 0 ? ` (${markedCount})` : ''}
                {markedCount > 0 && skipMark?.enabled === false && (
                  <span className="ml-1 inline-block size-1.5 rounded-full bg-faint" aria-label="本剧跳过已关闭" />
                )}
              </button>

              <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-amber-500"
                  checked={store.autoplayNext}
                  onChange={(e) => store.updateSettings({ autoplayNext: e.target.checked })}
                />
                自动连播
              </label>

              <label
                className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none"
                title="开启/关闭实时滚动弹幕（自动匹配剧名弹幕库，支持发送即时弹幕）"
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-amber-500"
                  checked={store.danmakuEnabled}
                  onChange={(e) => store.updateSettings({ danmakuEnabled: e.target.checked })}
                />
                弹幕{danmakuQuery.data?.comments?.length ? ` (${danmakuQuery.data.comments.length})` : ''}
              </label>

              {store.danmakuEnabled && (
                <form
                  className="inline-flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendDanmaku();
                  }}
                >
                  <input
                    type="text"
                    value={danmakuDraft}
                    onChange={(e) => setDanmakuDraft(e.target.value)}
                    placeholder="发一条弹幕..."
                    maxLength={60}
                    className="input !h-7 !py-0 !px-2 text-xs w-28 sm:w-36"
                  />
                  <button
                    type="submit"
                    disabled={!danmakuDraft.trim()}
                    className="btn-ghost btn-sm !h-7 !px-2 text-xs disabled:opacity-40"
                  >
                    发送
                  </button>
                </form>
              )}

              <span className="hidden xl:inline text-xs text-faint ml-auto">
                空格 暂停 · ←/→ 5s · F 全屏 · Alt+←/→ 切集 · Esc 缩为小窗
              </span>
            </div>
            )}

            <div className="px-4">
              <SkipMarkPanel
                open={skipPanelOpen}
                onClose={() => setSkipPanelOpen(false)}
                markKey={markKey}
                pendingStart={pendingStart}
                onPendingStart={setPendingStart}
                mobileMaxHeight={sheetMaxHeight}
                getPlayerClock={() => {
                  const api = playerApiRef.current;
                  if (!api) return null;
                  return {
                    currentTime: api.getCurrentTime(),
                    duration: api.getDuration(),
                    seek: (s) => api.seek(s),
                    pause: () => api.pause(),
                    isPaused: () => api.isPaused(),
                  };
                }}
              />
            </div>
          </div>

          {/* 右侧侧边控制栏：选集 / 换源 / 简介 */}
          <aside
            data-tv-watch-aside="1"
            className={cn(
              'border-line bg-surface-raised/60 flex flex-col overflow-hidden',
              standaloneWin || tvActive
                ? 'w-[300px] shrink-0 border-l h-full'
                : 'lg:border-l border-t lg:border-t-0 min-h-[320px] lg:min-h-0 lg:h-full',
              (miniWindowMode || ((standaloneWin || tvActive) && !sidebarOpen)) && 'hidden'
            )}
          >
            {/* 三栏分段切换头 */}
            <div className="shrink-0 p-3 pb-2.5 border-b border-line/60">
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-chip border border-line/50 text-xs">
                <button
                  type="button"
                  onClick={() => setRightTab('episodes')}
                  className={cn(
                    'py-1.5 rounded-lg font-medium transition-all',
                    rightTab === 'episodes'
                      ? 'bg-surface-raised text-content shadow-sm'
                      : 'text-muted hover:text-content'
                  )}
                >
                  选集{episodes.length > 0 ? ` (${episodes.length})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('sources')}
                  className={cn(
                    'py-1.5 rounded-lg font-medium transition-all',
                    rightTab === 'sources'
                      ? 'bg-surface-raised text-accent shadow-sm'
                      : 'text-muted hover:text-content'
                  )}
                >
                  换源
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('info')}
                  className={cn(
                    'py-1.5 rounded-lg font-medium transition-all',
                    rightTab === 'info'
                      ? 'bg-surface-raised text-content shadow-sm'
                      : 'text-muted hover:text-content'
                  )}
                >
                  简介
                </button>
              </div>
            </div>

            {/* 侧栏主体内容（独立纵向滚动） */}
            <div className="flex-1 min-h-0 p-3 flex flex-col overflow-hidden">
              {rightTab === 'episodes' && (
                <div className="flex flex-col h-full min-h-0">
                  <div className="shrink-0 flex items-center justify-between gap-2 mb-2.5">
                    <span className="text-xs text-muted truncate">
                      当前：{currentLabel || (episodes.length > 1 ? `第 ${currentIndex + 1} 集` : '正片')}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {episodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setBatchMode((v) => !v);
                            setBatchSelected([]);
                          }}
                          className={cn(
                            'btn-ghost btn-sm text-xs',
                            batchMode && 'bg-accent/15 text-accent font-medium'
                          )}
                          title="开启后点击集数即可多选并一键批量加入下载队列（#976）"
                        >
                          {batchMode ? '退出批量' : '批量下载'}
                        </button>
                      )}
                      {episodes.length > 1 && (
                        <button
                          type="button"
                          className="btn-ghost btn-sm text-xs shrink-0"
                          onClick={() => setReversed((v) => !v)}
                          aria-label={reversed ? '切换为正序排列' : '切换为倒序排列'}
                        >
                          <Icon
                            name="arrowDown"
                            className={cn('w-3.5 h-3.5 transition-transform', reversed && 'rotate-180')}
                          />
                          {reversed ? '正序' : '倒序'}
                        </button>
                      )}
                    </div>
                  </div>

                  {batchMode && episodes.length > 0 && (
                    <div className="shrink-0 mb-2.5 rounded-xl border border-accent/35 bg-accent/5 p-2 flex flex-wrap items-center justify-between gap-1.5 text-xs">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setBatchSelected(episodes.map((_, idx) => idx))}
                          className="px-2 py-1 rounded-md bg-chip text-muted hover:text-content"
                        >
                          全选
                        </button>
                        <button
                          type="button"
                          onClick={() => setBatchSelected([])}
                          className="px-2 py-1 rounded-md bg-chip text-muted hover:text-content"
                        >
                          清空
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={batchSelected.length === 0}
                        onClick={() => {
                          const picked = [...batchSelected]
                            .sort((a, b) => a - b)
                            .map((idx) => ({
                              url: episodes[idx],
                              title: `${videoTitle}${episodes.length > 1 ? ` 第${idx + 1}集` : ''}`,
                              format: 'MP4' as const,
                            }))
                            .filter((x) => Boolean(x.url));
                          enqueueBatchDownloads(picked);
                          setBatchSelected([]);
                          setBatchMode(false);
                        }}
                        className="btn-primary btn-sm text-xs disabled:opacity-40"
                      >
                        下载选中 ({batchSelected.length})
                      </button>
                    </div>
                  )}

                  {episodes.length === 0 ? (
                    detailQuery.isLoading ? (
                      <LoadingState />
                    ) : (
                      <EmptyState variant="plain" title={detailQuery.isError ? '获取剧集失败' : '暂无剧集信息'} />
                    )
                  ) : isBiliRecap && episodeTitles.length > 0 ? (
                    <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin pr-1 space-y-1.5">
                      {orderedEpisodes.map((realIndex) => {
                        const active = realIndex === currentIndex;
                        const label = episodeTitles[realIndex] || `第 ${realIndex + 1} 集`;
                        return (
                          <button
                            key={realIndex}
                            type="button"
                            onClick={() => goEpisode(realIndex)}
                            title={label}
                            className={cn(
                              'w-full text-left px-3 py-2 rounded-lg text-xs transition-colors flex items-center gap-2',
                              active
                                ? 'bg-accent text-on-accent font-medium shadow-sm'
                                : 'bg-chip/80 text-content hover:bg-chip-hover'
                            )}
                          >
                            <span className="shrink-0 tabular-nums opacity-75">P{realIndex + 1}</span>
                            <span className="truncate">{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-col flex-1 min-h-0">
                      {!batchMode && (
                        <EpisodeFilters
                          filters={list.filters}
                          selected={selected}
                          onSelect={(group) => setFilter({ key: groupKey, group })}
                        />
                      )}
                      <div key={selected} className={cn(
                        'grid gap-1.5 min-h-0 overflow-y-auto scrollbar-thin pr-1',
                        list.named ? 'grid-cols-1' : 'grid-cols-5 sm:grid-cols-8 lg:grid-cols-5'
                      )}>
                        {orderedEpisodes.map((realIndex) => {
                          const epUrl = episodes[realIndex];
                          const dlStatus = epUrl ? downloadStatuses[epUrl] : undefined;
                          const selectedInBatch = batchSelected.includes(realIndex);
                          return (
                            <EpisodeButton
                              key={realIndex}
                              index={realIndex}
                              label={list.named ? list.labels[realIndex] : undefined}
                              group={list.filters.length && selected === '全部' ? list.groups[realIndex] : undefined}
                              active={batchMode ? selectedInBatch : realIndex === currentIndex}
                              dlStatus={dlStatus}
                              onClick={() => {
                                if (batchMode) {
                                  setBatchSelected((prev) =>
                                    prev.includes(realIndex) ? prev.filter((x) => x !== realIndex) : [...prev, realIndex]
                                  );
                                } else {
                                  goEpisode(realIndex);
                                }
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {rightTab === 'sources' && (
                <InlineSourceSwitcher
                  currentTitle={videoTitle}
                  currentSourceKey={sourceKey}
                  currentVodId={vodId}
                  currentIndex={currentIndex}
                  onOpenFullModal={() => setSwitchOpen(true)}
                />
              )}

              {rightTab === 'info' && (
                <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin pr-1 space-y-3 text-xs">
                  <div className="flex items-start gap-3">
                    {videoInfo?.cover && !coverFailed && (
                      <div className="shrink-0 w-20 aspect-[2/3] rounded-lg overflow-hidden bg-chip border border-line/60">
                        <SmartImage
                          url={videoInfo.cover}
                          mode={store.imageProxyMode}
                          customProxy={store.customImageProxy}
                          alt={videoTitle}
                          className="w-full h-full object-cover"
                          onExhausted={() => setCoverFailed(true)}
                        />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <h2 className="text-sm font-semibold text-content leading-snug">{videoTitle}</h2>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {videoInfo?.year && <span className="tag bg-chip text-muted">{videoInfo.year}</span>}
                        {videoInfo?.area && <span className="tag bg-chip text-muted">{videoInfo.area}</span>}
                        {videoInfo?.typeName && <span className="tag bg-chip text-muted">{videoInfo.typeName}</span>}
                        {videoInfo?.remarks && <span className="tag bg-accent/15 text-accent">{videoInfo.remarks}</span>}
                      </div>
                      <p className="text-xs text-faint pt-1">当前来源：{source?.name || '直连播放'}</p>
                    </div>
                  </div>

                  {videoInfo?.director && (
                    <div className="text-muted">
                      <span className="text-faint">导演：</span>
                      {videoInfo.director}
                    </div>
                  )}
                  {videoInfo?.actor && (
                    <div className="text-muted leading-relaxed">
                      <span className="text-faint">主演：</span>
                      {videoInfo.actor}
                    </div>
                  )}
                  {videoInfo?.desc ? (
                    <div className="pt-2 border-t border-line/50 text-muted leading-relaxed whitespace-pre-line">
                      {videoInfo.desc.replace(/<[^>]+>/g, '').trim()}
                    </div>
                  ) : (
                    <p className="pt-2 border-t border-line/50 text-faint">暂无影片简介</p>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>

      {switchOpen && (
        <SwitchSourceModal
          currentTitle={videoTitle}
          currentSourceKey={sourceKey}
          currentVodId={vodId}
          currentIndex={currentIndex}
          onClose={() => setSwitchOpen(false)}
        />
      )}

      {handoffUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="手机扫码续播"
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setHandoffUrl(null);
          }}
        >
          <div className="w-full max-w-xs rounded-2xl border border-line bg-surface-raised p-5 text-center shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-content">手机扫码无缝续播</h3>
              <button
                type="button"
                onClick={() => setHandoffUrl(null)}
                className="p-1 rounded-lg text-muted hover:text-content hover:bg-hover"
                aria-label="关闭"
              >
                <Icon name="close" className="w-4 h-4" />
              </button>
            </div>
            <div className="mx-auto w-44 h-44 rounded-xl bg-white p-2 flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(handoffUrl)}`}
                alt="手机扫码续播二维码"
                className="w-full h-full object-contain"
              />
            </div>
            <p className="text-xs text-faint leading-relaxed">
              同一 Wi-Fi 下用 iPhone 相机或微信扫码，直接从当前进度接着看
            </p>
            <button
              type="button"
              className="btn-primary btn-sm w-full"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(handoffUrl);
                  toast('已复制续播链接', 'success');
                } catch {
                  toast('复制失败，请直接扫码', 'warning');
                }
              }}
            >
              复制局域网续播链接
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 集数按钮：激活时自动滚动进可视区，并展示该集下载状态角标（#976） */
function EpisodeButton({
  index,
  label,
  group,
  active,
  dlStatus,
  onClick,
}: {
  index: number;
  label?: string;
  group?: string;
  active: boolean;
  dlStatus?: DownloadStatus;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const badge =
    dlStatus === 'completed'
      ? { text: '✓', cls: 'text-emerald-400', title: '已下载' }
      : dlStatus === 'downloading' || dlStatus === 'waiting' || dlStatus === 'paused'
        ? { text: '↓', cls: 'text-amber-400', title: '下载中/排队中' }
        : dlStatus === 'error'
          ? { text: '!', cls: 'text-rose-400', title: '下载失败' }
          : null;

  return (
    <button
      ref={ref}
      type="button"
      title={badge ? `${label || `第 ${index + 1} 集`}（${badge.title}）` : label}
      aria-pressed={active}
      className={cn(
        'relative tabular-nums',
        label ? 'flex items-center gap-2 rounded-lg pl-2 pr-3 py-2 text-left text-xs' : 'btn btn-sm !px-1',
        active ? 'episode-active' : label ? 'bg-chip hover:bg-chip-hover' : 'btn-ghost'
      )}
      onClick={onClick}
    >
      <span className={label ? 'opacity-70' : undefined}>{index + 1}</span>
      {label && <span className="flex-1 min-w-0 break-words">{label}</span>}
      {group && <span className="shrink-0 opacity-75">{group}</span>}
      {badge && (
        <span className={cn('absolute top-0.5 right-1 text-[11px] font-bold leading-none', badge.cls)}>
          {badge.text}
        </span>
      )}
    </button>
  );
}
