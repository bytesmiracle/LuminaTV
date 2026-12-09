'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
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
import type { DanmakuComment } from '@/lib/types';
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
} from '@/components/download-manager';
import { Icon } from '@/components/icon';
import { useAuth } from '@/components/auth';
import { resolveSource, useAppStore } from '@/lib/store';
import { useMiniPlayerStore } from '@/lib/mini-player';
import { qualityKey } from '@/lib/quality';
import {
  clearProgress,
  progressKeyOf,
  saveProgress,
  updateHistoryProgress,
  upsertHistory,
  db,
  type DownloadStatus,
} from '@/lib/db';
import { cn, formatTime } from '@/lib/utils';

type RightPanelTab = 'episodes' | 'sources' | 'info';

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
  const store = useAppStore();
  const { canView } = useAuth();
  const { toast } = useToast();

  const sourceKey = searchParams.get('source') || '';
  const vodId = searchParams.get('id') || '';
  const directUrl = searchParams.get('url') || '';
  const titleParam = searchParams.get('title') || '';
  const indexParam = parseInt(searchParams.get('index') || '0', 10) || 0;

  const [rightTab, setRightTab] = useState<RightPanelTab>('episodes');
  const [reversed, setReversed] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [skipPanelOpen, setSkipPanelOpen] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSelected, setBatchSelected] = useState<number[]>([]);
  const [downloadStatuses, setDownloadStatuses] = useState<Record<string, DownloadStatus>>({});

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

  const source = resolveSource(store, sourceKey, {
    url: searchParams.get('sourceUrl') || undefined,
    detail: searchParams.get('detail') || undefined,
  });

  // 详情查询：无 id（纯直连链接分享）时跳过
  const detailQuery = useQuery({
    queryKey: ['detail', sourceKey, vodId, source?.url],
    queryFn: ({ signal }) => api.detail(vodId, source!, signal),
    enabled: Boolean(source && vodId && canView),
    staleTime: 5 * 60_000,
  });

  const episodes = useMemo(() => detailQuery.data?.episodes ?? [], [detailQuery.data]);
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

  const minimizeToFloat = useCallback(() => {
    suppressMiniOnExitRef.current = false;
    leaveToPrevious();
  }, [leaveToPrevious]);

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
    leaveToPrevious();
  }, [leaveToPrevious]);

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
    episodeLabel: episodes.length > 1 ? `第 ${currentIndex + 1} 集` : undefined,
    proxyPlayback: store.proxyPlayback,
    watchHref: typeof window !== 'undefined' ? `/watch${window.location.search}` : '/watch',
  };

  useEffect(() => {
    suppressMiniOnExitRef.current = false;
    useMiniPlayerStore.getState().closeMiniPlayer('vod');
    return () => {
      if (autoNextTimer.current) clearTimeout(autoNextTimer.current);
      if (suppressMiniOnExitRef.current) return;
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

  const handleEnded = useCallback(() => {
    if (vodId) clearProgress(sourceKey, vodId, currentIndex).catch(() => {});
    if (store.autoplayNext && currentIndex < episodes.length - 1) {
      autoNextTimer.current = setTimeout(() => goEpisode(currentIndex + 1), 800);
    }
  }, [store.autoplayNext, currentIndex, episodes.length, goEpisode, sourceKey, vodId]);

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

  // 键盘快捷键：Esc 缩小到悬浮小窗（未打开子弹窗时）、Alt+←/→ 切集
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !switchOpen && !skipPanelOpen) {
        if (document.fullscreenElement) return;
        e.preventDefault();
        minimizeToFloat();
        return;
      }
      if (!e.altKey) return;
      if (e.key === 'ArrowLeft' && currentIndex > 0) {
        e.preventDefault();
        goEpisode(currentIndex - 1);
      } else if (e.key === 'ArrowRight' && currentIndex < episodes.length - 1) {
        e.preventDefault();
        goEpisode(currentIndex + 1);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [currentIndex, episodes.length, goEpisode, minimizeToFloat, switchOpen, skipPanelOpen]);

  const orderedEpisodes = reversed ? [...episodes].map((_, i) => episodes.length - 1 - i) : episodes.map((_, i) => i);

  if (!canView) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-black/80">
        <p className="text-faint text-sm">等待访问验证...</p>
      </div>
    );
  }

  if (!source) {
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
      aria-modal="true"
      aria-label={`正在播放 ${videoTitle}`}
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 lg:p-6 bg-black/82 backdrop-blur-md animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          minimizeToFloat();
        }
      }}
    >
      {/* 居中点播剧场大窗：与直播大窗统一视觉语言，内部左右双栏 */}
      <div className="w-full max-w-[1320px] max-h-[94vh] flex flex-col rounded-2xl border border-line/80 bg-surface shadow-2xl overflow-hidden overscroll-contain">
        {/* 顶部剧场控制栏 */}
        <header className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-line bg-surface-raised">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-accent shrink-0 shadow-[0_0_8px_rgba(245,158,11,0.6)]" aria-hidden />
            <h1 className="text-sm sm:text-base font-bold text-content truncate" title={videoTitle}>
              {videoTitle}
            </h1>
            <span className="hidden sm:inline-flex tag bg-chip text-muted shrink-0">
              {source.name}
            </span>
            {episodes.length > 0 && (
              <span className="inline-flex tag bg-accent/15 text-accent shrink-0 tabular-nums">
                {episodes.length > 1 ? `第 ${currentIndex + 1}/${episodes.length} 集` : '正片'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {episodes.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={currentIndex <= 0}
                  onClick={() => goEpisode(currentIndex - 1)}
                  className="inline-flex btn-ghost btn-sm text-[11px] sm:text-xs !px-2 disabled:opacity-40"
                  title="上一集（Alt+←）"
                >
                  上集
                </button>
                <button
                  type="button"
                  disabled={currentIndex >= episodes.length - 1}
                  onClick={() => goEpisode(currentIndex + 1)}
                  className="inline-flex btn-ghost btn-sm text-[11px] sm:text-xs !px-2 disabled:opacity-40"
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

            <button
              type="button"
              onClick={minimizeToFloat}
              className="btn-ghost btn-sm text-xs"
              title="缩小为右下角悬浮小窗（可拖拽、缩放，且与直播小窗互不覆盖）"
            >
              小窗悬浮
            </button>

            <button
              type="button"
              className="btn-ghost btn-sm text-xs"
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

            <button
              type="button"
              onClick={closeAndStop}
              aria-label="关闭播放器"
              title="停止播放并关闭"
              className="rounded-lg p-2 text-muted hover:text-content hover:bg-hover transition-colors"
            >
              <Icon name="close" className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* 主体左右双栏：左侧播放器 + 底部控制条，右侧「选集 / 换源 / 简介」 */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_350px] overflow-y-auto lg:overflow-hidden scrollbar-thin">
          {/* 左侧主播放区 */}
          <div className="flex flex-col min-w-0 bg-black/20 lg:overflow-y-auto scrollbar-thin">
            <div ref={playerFrameRef} className="relative aspect-video w-full bg-black shrink-0 overflow-hidden">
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
                    onRequestSwitchSource={() => setRightTab('sources')}
                    episodeKey={`${sourceKey}:${vodId}:${currentIndex}`}
                    nextUrl={currentIndex + 1 < episodes.length ? episodes[currentIndex + 1] : undefined}
                    nextEpisodeKey={currentIndex + 1 < episodes.length ? `${sourceKey}:${vodId}:${currentIndex + 1}` : undefined}
                    getRestorePosition={getRestorePosition}
                    onTimeUpdate={handleProgress}
                    onPause={handleProgress}
                    onEnded={handleEnded}
                    hasPrevEpisode={currentIndex > 0}
                    hasNextEpisode={episodes.length > 0 && currentIndex < episodes.length - 1}
                    onPrevEpisode={() => goEpisode(currentIndex - 1)}
                    onNextEpisode={() => goEpisode(currentIndex + 1)}
                    onQuality={(height) => {
                      if (!sourceKey || !vodId) return;
                      useAppStore.getState().setQuality({
                        [qualityKey(sourceKey, vodId)]: { height, from: 'play', timestamp: Date.now() },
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
                </>
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  {detailQuery.isLoading ? (
                    <Spinner size="lg" />
                  ) : (
                    <div className="text-center px-4">
                      <p className="text-faint text-sm mb-3">
                        {detailQuery.isError ? '视频加载失败，可直接在右侧切换其他资源' : '无可用播放地址'}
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

            {/* 播放器下方精简控制栏 */}
            <div className="shrink-0 px-4 py-2.5 border-t border-line/60 bg-surface-raised/60 flex flex-wrap items-center gap-2.5">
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
                title="开启后由本地服务端中转拉流，适合直连卡顿或跨域受限的源"
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-amber-500"
                  checked={store.proxyPlayback}
                  onChange={(e) => store.updateSettings({ proxyPlayback: e.target.checked })}
                />
                代理播放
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
                    className="btn-ghost btn-sm !h-7 !px-2 text-[11px] disabled:opacity-40"
                  >
                    发送
                  </button>
                </form>
              )}

              <span className="hidden xl:inline text-[11px] text-faint ml-auto">
                空格 暂停 · ←/→ 5s · F 全屏 · Alt+←/→ 切集 · Esc 缩为小窗
              </span>
            </div>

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
          <aside className="lg:border-l border-t lg:border-t-0 border-line bg-surface-raised/50 flex flex-col min-h-[320px] lg:min-h-0 lg:h-full overflow-hidden">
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
                      当前：{episodes.length > 1 ? `第 ${currentIndex + 1} 集` : '正片'}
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
                    <div className="shrink-0 mb-2.5 rounded-xl border border-accent/35 bg-accent/5 p-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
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
                        className="btn-primary btn-sm text-[11px] disabled:opacity-40"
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
                  ) : (
                    <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin pr-1">
                      <div className="grid grid-cols-5 sm:grid-cols-8 lg:grid-cols-5 gap-1.5">
                        {orderedEpisodes.map((realIndex) => {
                          const epUrl = episodes[realIndex];
                          const dlStatus = epUrl ? downloadStatuses[epUrl] : undefined;
                          const selectedInBatch = batchSelected.includes(realIndex);
                          return (
                            <EpisodeButton
                              key={realIndex}
                              index={realIndex}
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
                      <p className="text-[11px] text-faint pt-1">当前来源：{source.name}</p>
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
            <p className="text-[11px] text-faint leading-relaxed">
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
  active,
  dlStatus,
  onClick,
}: {
  index: number;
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
      title={badge ? `第 ${index + 1} 集（${badge.title}）` : undefined}
      className={cn('relative btn btn-sm !px-1 tabular-nums', active ? 'episode-active' : 'btn-ghost')}
      onClick={onClick}
    >
      {index + 1}
      {badge && (
        <span className={cn('absolute top-0.5 right-1 text-[9px] font-bold leading-none', badge.cls)}>
          {badge.text}
        </span>
      )}
    </button>
  );
}
