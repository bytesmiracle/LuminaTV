'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Hls from 'hls.js';
import { useMiniPlayerStore, type MiniPlayerSession } from '@/lib/mini-player';
import {
  buildAccelProxyUrl,
  createHlsLoader,
  isNativeDirectMediaUrl,
  resolvePlayableMediaUrl,
} from '@/lib/hls-loader';
import { getVideoPrefetcher } from '@/lib/video-prefetcher';
import { loadCacheSettings } from '@/lib/video-cache';
import { useAppStore } from '@/lib/store';
import {
  isDesktopApp,
  isStandalonePopup,
  MINI_SYNC_CHANNEL,
  openPlayerWindow,
  saveMiniPopupSession,
} from '@/lib/desktop-window';
import { Icon } from './icon';
import {
  DEFAULT_ACCEL_STATE,
  PlaybackAccelBadge,
  measureBufferedAhead,
  type PlaybackAccelState,
} from './playback-accel-badge';

const MIN_WIDTH = 260;
const MAX_WIDTH = 760;
const DEFAULT_WIDTH = 370;

export const LIVE_RESTORE_EVENT = 'luminatv:live-restore-theater';
export const MV_RESTORE_EVENT = 'luminatv:mv-restore-theater';
export const SHORTS_RESTORE_EVENT = 'luminatv:shorts-restore-theater';

function widthStorageKey(mode: 'vod' | 'live') {
  return `lumina-mini-player-width-${mode}`;
}

/**
 * 单个独立的跨页可拖拽、可缩放悬浮小窗：
 * - 点播（vod）与直播（live）各持独立实例、位置、尺寸与播放流，互不覆盖；
 * - 任意点击/拖拽/缩放立即调用 onFocus 将自身置顶覆盖另一个悬浮窗。
 */
function MiniPlayerCard({
  session,
  isFront,
  onFocus,
  onClose,
}: {
  session: MiniPlayerSession;
  isFront: boolean;
  onFocus: () => void;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const updateMiniTime = useMiniPlayerStore((s) => s.updateMiniTime);
  const miniPlayerAutoPlay = useAppStore((s) => s.miniPlayerAutoPlay);
  const adFilter = useAppStore((s) => s.adFilter);

  const cardRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dragRef = useRef<{ offsetX: number; offsetY: number; width: number; height: number } | null>(null);
  const resizeRef = useRef<{
    startX: number;
    startWidth: number;
    startLeft: number;
    dir: 'se' | 'sw' | 'e' | 'w';
  } | null>(null);

  const isLive = session.mode === 'live';
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [width, setWidth] = useState<number>(DEFAULT_WIDTH);
  const [paused, setPaused] = useState(false);
  const [accelState, setAccelState] = useState<PlaybackAccelState>(DEFAULT_ACCEL_STATE);
  const [miniHovered, setMiniHovered] = useState(false);
  const [accelOpen, setAccelOpen] = useState(false);
  const miniHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pokeMiniHover = () => {
    setMiniHovered(true);
    if (miniHoverTimerRef.current) clearTimeout(miniHoverTimerRef.current);
    miniHoverTimerRef.current = setTimeout(() => {
      setMiniHovered(false);
    }, 1800);
  };

  useEffect(() => {
    return () => {
      if (miniHoverTimerRef.current) clearTimeout(miniHoverTimerRef.current);
    };
  }, []);

  // 读取各自上次记忆的小窗宽度
  useEffect(() => {
    try {
      const saved = parseInt(localStorage.getItem(widthStorageKey(session.mode)) || '', 10);
      if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
        setWidth(saved);
      }
    } catch { /* 忽略 */ }
  }, [session.mode]);

  // 横竖屏切换或窗口尺寸变化时自动把小窗钳位回可视区域内，避免旋转后跑出屏幕外
  useEffect(() => {
    const clampToViewport = () => {
      const rect = cardRef.current?.getBoundingClientRect();
      const cardW = rect?.width || Math.min(width, Math.max(220, window.innerWidth - 16));
      const cardH = rect?.height || Math.round((cardW * 9) / 16) + 42;
      setPos((prev) => {
        if (!prev) return prev;
        const maxX = Math.max(8, window.innerWidth - cardW - 8);
        const maxY = Math.max(8, window.innerHeight - cardH - 8);
        const nx = Math.min(maxX, Math.max(8, prev.x));
        const ny = Math.min(maxY, Math.max(8, prev.y));
        return nx === prev.x && ny === prev.y ? prev : { x: nx, y: ny };
      });
    };
    let orientTimer: ReturnType<typeof setTimeout> | null = null;
    const onViewportChange = () => {
      clampToViewport();
      if (orientTimer) clearTimeout(orientTimer);
      orientTimer = setTimeout(clampToViewport, 140);
    };
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    return () => {
      if (orientTimer) clearTimeout(orientTimer);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('orientationchange', onViewportChange);
    };
  }, [width]);

  // 挂载 HLS / 原生视频（各自独立生命周期）
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const shouldAutoPlay = session.mode === 'live' || session.autoPlayOnSwitch ? true : miniPlayerAutoPlay;
    setPaused(!shouldAutoPlay);

    const rawUrl = session.url;
    const proxyPrefix = session.mode === 'live' ? '/api/live/stream?url=' : '/api/proxy?url=';
    const buildProxy = (u: string) =>
      session.mode === 'live' ? `${proxyPrefix}${encodeURIComponent(u)}` : buildAccelProxyUrl(u);
    const resolvedVod =
      session.mode === 'live'
        ? { url: session.proxyPlayback && !rawUrl.startsWith('/api/') ? buildProxy(rawUrl) : rawUrl, proxied: Boolean(session.proxyPlayback) }
        : resolvePlayableMediaUrl(rawUrl, Boolean(session.proxyPlayback));
    const startUrl = resolvedVod.url;
    const miniFallbackUrl = session.proxyPlayback
      ? null
      : resolvedVod.proxied
        ? rawUrl
        : buildProxy(rawUrl);
    const miniEpisodeKey = session.shortsId
      ? `short:${session.shortsId}:${session.shortsEp ?? 0}:mini`
      : `mini:${session.watchHref || rawUrl}`;
    const seekTarget = session.mode === 'vod' ? Math.max(0, session.currentTime || 0) : 0;
    let restored = false;
    let nativeTimer: ReturnType<typeof setTimeout> | null = null;
    let activeMountUrl = startUrl;
    let lastPrefetchAt = 0;
    let lastHudAt = 0;

    const syncMiniHud = (force = false) => {
      if (isLive) return;
      const now = Date.now();
      if (!force && now - lastHudAt < 900) return;
      lastHudAt = now;
      const ahead = measureBufferedAhead(video);
      setAccelState((prev) =>
        Math.round(prev.bufferedAheadSec) === Math.round(ahead)
          ? prev
          : { ...prev, bufferedAheadSec: ahead }
      );
    };

    const ensureMiniPrefetch = (streamUrl: string, curSec: number, horizonOverride?: number) => {
      if (isLive || !streamUrl || isNativeDirectMediaUrl(streamUrl)) return;
      getVideoPrefetcher().ensure({
        m3u8Url: streamUrl,
        currentTime: curSec,
        episodeKey: miniEpisodeKey,
        horizonSeconds: horizonOverride,
        concurrency: 3,
        onProgress: (stats) => {
          setAccelState((prev) => ({
            ...prev,
            prefetch: stats,
            bufferedAheadSec: measureBufferedAhead(video),
          }));
        },
      });
    };

    const onLoadedMeta = () => {
      if (session.mode === 'vod' && !restored && seekTarget > 1 && Number.isFinite(video.duration) && seekTarget < video.duration - 1) {
        try {
          video.currentTime = seekTarget;
        } catch { /* 忽略 */ }
      }
      restored = true;
      if (shouldAutoPlay) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    };
    const onPlay = () => {
      if (nativeTimer) {
        clearTimeout(nativeTimer);
        nativeTimer = null;
      }
      setPaused(false);
    };
    const onPlaying = () => {
      setPaused(false);
      if (!isLive) getVideoPrefetcher().setThrottled(false);
    };
    const onWaiting = () => {
      if (!isLive) getVideoPrefetcher().setThrottled(true);
    };
    const onPause = () => {
      setPaused(true);
      if (!isLive) {
        getVideoPrefetcher().setThrottled(false);
        if (!video.ended) ensureMiniPrefetch(activeMountUrl, video.currentTime || 0, 0);
      }
    };
    const onSeeked = () => {
      if (!isLive) ensureMiniPrefetch(activeMountUrl, video.currentTime || 0);
    };
    const onTimeUpdate = () => {
      if (session.mode === 'vod' && Number.isFinite(video.currentTime)) {
        updateMiniTime('vod', video.currentTime);
        syncMiniHud(false);
        const now = Date.now();
        if (now - lastPrefetchAt > 25_000) {
          lastPrefetchAt = now;
          ensureMiniPrefetch(activeMountUrl, video.currentTime);
        }
      }
    };

    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('pause', onPause);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('timeupdate', onTimeUpdate);

    const isAppleNativeHls =
      session.mode === 'live' &&
      Boolean(video.canPlayType('application/vnd.apple.mpegurl')) &&
      !/Chrome|Chromium|Edg/i.test(navigator.userAgent);

    let remainingFallback = miniFallbackUrl;

    const mountNative = (srcUrl: string) => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      activeMountUrl = srcUrl;
      if (!isLive) {
        const rangeProxied = srcUrl.startsWith('/api/proxy');
        setAccelState({
          ...DEFAULT_ACCEL_STATE,
          engine: rangeProxied ? 'range-proxy' : 'native-direct',
          threads: rangeProxied ? 4 : 1,
          workerEnabled: false,
        });
      }
      if (nativeTimer) {
        clearTimeout(nativeTimer);
        nativeTimer = null;
      }
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch { /* 忽略 */ }

      const onErr = () => {
        video.removeEventListener('error', onErr);
        if (remainingFallback) {
          const next = remainingFallback;
          remainingFallback = null;
          mountNative(next);
        }
      };
      video.addEventListener('error', onErr, { once: true });
      if (remainingFallback && !srcUrl.startsWith('/api/')) {
        nativeTimer = setTimeout(() => {
          if (video.paused && video.readyState < 2 && remainingFallback) {
            const next = remainingFallback;
            remainingFallback = null;
            mountNative(next);
          }
        }, 5000);
      }
      video.src = srcUrl;
      video.load();
      if (shouldAutoPlay) video.play().catch(() => {});
    };

    const mountHls = (srcUrl: string) => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      activeMountUrl = srcUrl;

      if (isNativeDirectMediaUrl(srcUrl) || isAppleNativeHls) {
        mountNative(srcUrl);
        return;
      }

      if (Hls.isSupported()) {
        const cacheEnabled = !isLive && loadCacheSettings().enabled;
        if (!isLive) {
          setAccelState({
            ...DEFAULT_ACCEL_STATE,
            engine: cacheEnabled ? 'hls-prefetch' : 'hls-direct',
            threads: cacheEnabled ? 3 : 1,
            workerEnabled: true,
          });
        }
        const hls = new Hls({
          enableWorker: true,
          backBufferLength: isLive ? 20 : 45,
          maxBufferLength: isLive ? 20 : cacheEnabled ? 60 : 25,
          maxMaxBufferLength: isLive ? 40 : cacheEnabled ? 180 : 45,
          maxBufferSize: (isLive ? 20 : cacheEnabled ? 50 : 25) * 1000 * 1000,
          fragLoadingMaxRetry: 4,
          startPosition: seekTarget > 1 ? seekTarget : -1,
          ...(!isLive
            ? {
                loader: createHlsLoader(Hls, {
                  blockAd: adFilter,
                  onProbe: (hit) =>
                    setAccelState((prev) => ({
                      ...prev,
                      cacheHits: prev.cacheHits + (hit ? 1 : 0),
                      cacheMisses: prev.cacheMisses + (hit ? 0 : 1),
                    })),
                }),
              }
            : null),
        });
        hlsRef.current = hls;
        hls.loadSource(srcUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          lastPrefetchAt = Date.now();
          ensureMiniPrefetch(srcUrl, seekTarget);
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal && remainingFallback) {
            const next = remainingFallback;
            remainingFallback = null;
            mountHls(next);
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        mountNative(srcUrl);
      }
    };

    mountHls(startUrl);

    return () => {
      if (nativeTimer) clearTimeout(nativeTimer);
      if (!isLive) getVideoPrefetcher().stop();
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('timeupdate', onTimeUpdate);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch { /* 忽略 */ }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.url, session.mode, session.proxyPlayback, miniPlayerAutoPlay, adFilter, updateMiniTime]);

  // 拖拽移动 & 拖拽缩放大小
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (d) {
        const maxX = Math.max(8, window.innerWidth - d.width - 8);
        const maxY = Math.max(8, window.innerHeight - d.height - 8);
        setPos({
          x: Math.min(maxX, Math.max(8, e.clientX - d.offsetX)),
          y: Math.min(maxY, Math.max(8, e.clientY - d.offsetY)),
        });
        return;
      }
      const r = resizeRef.current;
      if (r) {
        const maxAllowed = Math.min(MAX_WIDTH, window.innerWidth - 24);
        if (r.dir === 'se' || r.dir === 'e') {
          const nextW = Math.min(maxAllowed, Math.max(MIN_WIDTH, Math.round(r.startWidth + (e.clientX - r.startX))));
          setWidth(nextW);
        } else {
          const delta = r.startX - e.clientX;
          const nextW = Math.min(maxAllowed, Math.max(MIN_WIDTH, Math.round(r.startWidth + delta)));
          const actualDelta = nextW - r.startWidth;
          const nextLeft = Math.max(8, r.startLeft - actualDelta);
          setWidth(nextW);
          setPos((prev) => (prev ? { ...prev, x: nextLeft } : prev));
        }
      }
    };
    const onUp = () => {
      if (resizeRef.current) {
        try {
          const currentW = cardRef.current?.getBoundingClientRect().width;
          if (currentW) localStorage.setItem(widthStorageKey(session.mode), String(Math.round(currentW)));
        } catch { /* 忽略 */ }
      }
      dragRef.current = null;
      resizeRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [session.mode]);

  const startDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button')) return;
      const rect = cardRef.current?.getBoundingClientRect();
      if (!rect) return;
      onFocus();
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch { /* 忽略 */ }
      dragRef.current = {
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        width: rect.width,
        height: rect.height,
      };
    },
    [onFocus]
  );

  const startResize = useCallback(
    (dir: 'se' | 'sw' | 'e' | 'w') => (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = cardRef.current?.getBoundingClientRect();
      if (!rect) return;
      onFocus();
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch { /* 忽略 */ }
      if (!pos) {
        setPos({ x: rect.left, y: rect.top });
      }
      resizeRef.current = {
        startX: e.clientX,
        startWidth: rect.width,
        startLeft: rect.left,
        dir,
      };
    },
    [pos, onFocus]
  );

  const returnToFull = () => {
    if (session.mode === 'live') {
      const target = session.watchHref;
      onClose();
      if (pathname === '/live') {
        window.dispatchEvent(new CustomEvent(LIVE_RESTORE_EVENT));
      } else {
        router.push(target);
      }
      return;
    }
    const cur = Math.floor(videoRef.current?.currentTime || session.currentTime || 0);
    if (session.mvId) {
      const mvId = session.mvId;
      const br = session.mvBr || '1080';
      onClose();
      if (pathname === '/music') {
        window.dispatchEvent(new CustomEvent(MV_RESTORE_EVENT, { detail: { mvId, br, currentTime: cur } }));
      } else {
        router.push(`/music?mv=${encodeURIComponent(mvId)}&br=${encodeURIComponent(br)}&t=${cur}`);
      }
      return;
    }
    if (session.shortsId) {
      const shortsId = session.shortsId;
      const ep = session.shortsEp ?? 0;
      onClose();
      if (pathname === '/shorts') {
        window.dispatchEvent(new CustomEvent(SHORTS_RESTORE_EVENT, { detail: { shortsId, ep, currentTime: cur } }));
      } else {
        router.push(`/shorts?short=${encodeURIComponent(shortsId)}&ep=${ep}&t=${cur}`);
      }
      return;
    }
    let target = session.watchHref;
    try {
      const u = new URL(target, window.location.origin);
      if (cur > 2) u.searchParams.set('position', String(cur));
      target = `${u.pathname}${u.search}`;
    } catch { /* 忽略 */ }
    onClose();
    router.push(target);
  };

  // 默认停靠位置错开：直播右上角、点播右下角，双窗共存时天然不重叠
  const defaultPosStyle = isLive
    ? { top: '72px', right: '20px' }
    : { right: '20px', bottom: '20px' };

  return (
    <div
      ref={cardRef}
      role="region"
      aria-label={`${isLive ? '直播' : '点播'}悬浮小窗：${session.title}`}
      onPointerDownCapture={onFocus}
      style={{
        ...(pos ? { left: `${pos.x}px`, top: `${pos.y}px` } : defaultPosStyle),
        width: `${width}px`,
        maxWidth: 'min(calc(100vw - 16px), max(240px, calc((100vh - 64px) * 1.45)))',
      }}
      className={`fixed rounded-2xl border-2 bg-surface transition-shadow ${
        isFront
          ? 'z-[62] border-accent/80 shadow-[0_22px_55px_-10px_rgba(0,0,0,0.82)]'
          : 'z-[60] border-line/80 shadow-[0_14px_38px_-12px_rgba(0,0,0,0.65)]'
      }`}
    >
      {/* 可拖拽顶部栏（touch-none 防止安卓 WebView 拦截成页面滚动导致拖不动） */}
      <div
        onPointerDown={startDrag}
        title="按住拖动悬浮小窗位置（拖拉边角可缩放大小）"
        className="flex items-center justify-between gap-2 px-3 py-2 rounded-t-[14px] border-b border-line bg-surface-raised cursor-grab active:cursor-grabbing select-none touch-none"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isLive ? 'bg-rose-500 animate-pulse' : paused ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'
            }`}
          />
          <span className="text-[10px] px-1 py-0.5 rounded bg-chip text-faint shrink-0">
            {session.badgeLabel || (isLive ? '直播' : '点播')}
          </span>
          <span className="text-xs font-semibold text-content truncate">{session.title}</span>
          {session.episodeLabel && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-chip text-muted shrink-0 max-w-[76px] truncate">
              {session.episodeLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={returnToFull}
            className="btn-ghost btn-sm text-[11px] px-2 py-0.5"
            title={isLive ? '还原为直播大窗' : '回到完整播放页继续观看'}
          >
            {isLive ? '还原大窗' : '回到播放'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={`关闭${isLive ? '直播' : '点播'}悬浮小窗`}
            title="停止并关闭小窗"
            className="rounded-lg p-1 text-muted hover:text-content hover:bg-hover transition-colors"
          >
            <Icon name="close" className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 16:9 悬浮视频区（仅内层裁剪圆角，允许加速详情浮层不被小窗底边裁切） */}
      <div
        onMouseMove={pokeMiniHover}
        onMouseEnter={pokeMiniHover}
        onMouseLeave={() => {
          if (miniHoverTimerRef.current) clearTimeout(miniHoverTimerRef.current);
          if (!accelOpen) setMiniHovered(false);
        }}
        className="relative aspect-video w-full rounded-b-[14px] bg-black"
      >
        <div className="w-full h-full rounded-b-[14px] overflow-hidden">
          <video
            ref={videoRef}
            controls
            playsInline
            className="w-full h-full object-contain"
          />
          {paused && !isLive && (
            <button
              type="button"
              onClick={() => videoRef.current?.play().catch(() => {})}
              className="absolute inset-0 flex items-center justify-center bg-black/35 hover:bg-black/25 transition-colors"
              aria-label="继续播放"
            >
              <span className="px-3 py-1.5 rounded-full bg-black/75 border border-white/20 text-xs text-white font-medium shadow-lg">
                已暂停 · 点击继续播放
              </span>
            </button>
          )}
        </div>
        {!isLive && (
          <div
            className={`absolute top-2 right-2 z-30 transition-opacity duration-200 ${
              miniHovered || paused || accelOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <PlaybackAccelBadge state={accelState} compact onOpenChange={setAccelOpen} />
          </div>
        )}
      </div>

      {/* 左右边缘 & 左下/右下角缩放手柄 */}
      <div
        onPointerDown={startResize('w')}
        className="absolute top-10 bottom-3 left-0 w-2.5 cursor-ew-resize touch-none"
        title="拖拽调整宽度"
      />
      <div
        onPointerDown={startResize('e')}
        className="absolute top-10 bottom-3 right-0 w-2.5 cursor-ew-resize touch-none"
        title="拖拽调整宽度"
      />
      <div
        onPointerDown={startResize('sw')}
        className="absolute bottom-0 left-0 w-5 h-5 cursor-nesw-resize touch-none"
        title="拖拽缩放小窗"
      />
      <div
        onPointerDown={startResize('se')}
        className="absolute bottom-0 right-0 w-5 h-5 cursor-nwse-resize touch-none flex items-end justify-end p-0.5 text-white/50 hover:text-accent"
        title="拖拽缩放小窗"
      >
        <svg className="w-2.5 h-2.5" viewBox="0 0 10 10" fill="currentColor" aria-hidden>
          <path d="M9 1L1 9h2l6-6V1zm0 4L5 9h2l2-2V5z" />
        </svg>
      </div>
    </div>
  );
}

/**
 * 全局悬浮窗容器：同时独立挂载「点播小窗」与「直播小窗」，允许两者共存，谁被操作谁置顶。
 */
export function GlobalMiniPlayer() {
  const pathname = usePathname();
  const vod = useMiniPlayerStore((s) => s.vod);
  const live = useMiniPlayerStore((s) => s.live);
  const activeMode = useMiniPlayerStore((s) => s.activeMode);
  const closeMiniPlayer = useMiniPlayerStore((s) => s.closeMiniPlayer);
  const bringToFront = useMiniPlayerStore((s) => s.bringToFront);

  // 桌面原生应用主界面：所有悬浮小窗自动托管为独立 OS 单例窗口（点播/直播各最多 1 个），不再渲染页面内小窗
  useEffect(() => {
    if (!isDesktopApp() || isStandalonePopup()) return;
    const handoff = (session: MiniPlayerSession) => {
      saveMiniPopupSession(session);
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel(MINI_SYNC_CHANNEL);
        ch.postMessage({ type: 'update-mini', session });
        ch.close();
      }
      openPlayerWindow({
        id: session.mode === 'live' ? 'live' : 'vod',
        url: `/player-pop?mode=mini&channel=${session.mode}`,
        title: session.title,
        width: 420,
        height: 236,
        topmost: true,
      });
      closeMiniPlayer(session.mode);
    };
    if (vod) handoff(vod);
    if (live) handoff(live);
  }, [vod, live, closeMiniPlayer]);

  // 回到 /watch 点播播放页时只收起「点播」小窗，不干扰「直播」小窗
  useEffect(() => {
    if (pathname === '/watch' && vod) {
      closeMiniPlayer('vod');
    }
  }, [pathname, vod, closeMiniPlayer]);

  if (isDesktopApp() && !isStandalonePopup()) return null;

  return (
    <>
      {vod && pathname !== '/watch' && (
        <MiniPlayerCard
          session={vod}
          isFront={activeMode === 'vod' || !live}
          onFocus={() => bringToFront('vod')}
          onClose={() => closeMiniPlayer('vod')}
        />
      )}
      {live && (
        <MiniPlayerCard
          session={live}
          isFront={activeMode === 'live' || !vod || pathname === '/watch'}
          onFocus={() => bringToFront('live')}
          onClose={() => closeMiniPlayer('live')}
        />
      )}
    </>
  );
}
