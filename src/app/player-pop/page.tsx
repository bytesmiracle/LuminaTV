'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import Hls from 'hls.js';
import { GlobalMusicBar } from '@/components/global-music-bar';
import { Icon } from '@/components/icon';
import { Spinner } from '@/components/states';
import { WindowControls } from '@/components/window-controls';
import { api } from '@/lib/client-api';
import type { MiniPlayerMode, MiniPlayerSession } from '@/lib/mini-player';
import type { LiveChannel, ShortFeedItem } from '@/lib/types';
import {
  appendStandaloneParam,
  clearMiniPopupSession,
  closePlayerWindow,
  focusMainWindow,
  LIVE_POPUP_STORAGE_KEY,
  MINI_SYNC_CHANNEL,
  openPlayerWindow,
  readMiniPopupSession,
  resizePlayerWindow,
  setPlayerWindowTopmost,
  SHORTS_POPUP_STORAGE_KEY,
  startNativePopupDrag,
  toggleMaximizePlayerWindow,
  minimizePlayerWindow,
} from '@/lib/desktop-window';
import {
  buildAccelProxyUrl,
  createHlsLoader,
  isNativeDirectMediaUrl,
  resolvePlayableMediaUrl,
  shouldDefaultProxyPlayback,
} from '@/lib/hls-loader';
import { hydrateLiveProbeResults, useAppStore } from '@/lib/store';
import { isSlowSource } from '@/lib/live-channel-filter';
import { cn } from '@/lib/utils';

const LivePlayer = dynamic(() => import('@/components/live-player').then((m) => m.LivePlayer), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-black">
      <Spinner size="lg" />
    </div>
  ),
});

const LIVE_SYNC_CHANNEL = 'lumina-live-sync-v1';
const SHORTS_SYNC_CHANNEL = 'lumina-shorts-sync-v1';

interface LivePopupState {
  channel: LiveChannel;
  list: LiveChannel[];
}

interface ShortsPopupState {
  item: ShortFeedItem;
  list: ShortFeedItem[];
  index: number;
}

function readLivePopupState(): LivePopupState | null {
  try {
    const raw = localStorage.getItem(LIVE_POPUP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LivePopupState;
    return parsed?.channel?.url ? parsed : null;
  } catch {
    return null;
  }
}

function readShortsPopupState(): ShortsPopupState | null {
  try {
    const raw = localStorage.getItem(SHORTS_POPUP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ShortsPopupState;
    return parsed?.item ? parsed : null;
  } catch {
    return null;
  }
}

/** 独立直播大窗 ↔ 摸鱼小窗（支持置顶切换、边缘缩放、快捷换台与频道测速显示） */
function StandaloneLiveWindow() {
  const volumeBoost = useAppStore((s) => s.volumeBoost);
  const liveProbeResults = useAppStore((s) => s.liveProbeResults);
  const [state, setState] = useState<LivePopupState | null>(() => readLivePopupState());
  const [miniMode, setMiniMode] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [miniHover, setMiniHover] = useState(true);
  const [searchKw, setSearchKw] = useState('');
  const [onlyOk, setOnlyOk] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(100);
  const [probing, setProbing] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const probeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 860) setSidebarOpen(false);
    void hydrateLiveProbeResults();
  }, []);

  const pokeHover = useCallback(() => {
    setMiniHover(true);
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setMiniHover(false), 2000);
  }, []);

  useEffect(
    () => () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      probeAbortRef.current?.abort();
    },
    []
  );

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(LIVE_SYNC_CHANNEL);
    ch.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; payload?: LivePopupState };
      if (msg?.type === 'select-live' && msg.payload?.channel?.url) {
        setState(msg.payload);
      }
    };
    return () => ch.close();
  }, []);

  const togglePinned = () => {
    setPinned((prev) => {
      const next = !prev;
      setPlayerWindowTopmost(next, 'live');
      return next;
    });
  };

  const enterMini = () => {
    setMiniMode(true);
    setPinned(true);
    pokeHover();
    resizePlayerWindow({ id: 'live', width: 420, height: 236, topmost: true, title: state?.channel.name || '电视直播' });
  };

  const restoreBig = () => {
    setMiniMode(false);
    setPinned(false);
    resizePlayerWindow({ id: 'live', width: 1100, height: 650, topmost: false, title: state?.channel.name || '电视直播' });
  };

  const switchOffset = (delta: 1 | -1) => {
    if (!state || state.list.length < 2) return;
    const idx = state.list.findIndex((c) => c.url === state.channel.url);
    const nextIdx = idx === -1 ? 0 : (idx + delta + state.list.length) % state.list.length;
    setState({ ...state, channel: state.list[nextIdx] });
  };

  const channel = state?.channel;
  const list = useMemo(() => state?.list ?? [], [state?.list]);

  const filteredChannels = useMemo(() => {
    const kw = searchKw.trim().toLowerCase();
    return list.filter((c) => {
      if (kw && !c.name.toLowerCase().includes(kw) && !(c.group || '').toLowerCase().includes(kw)) {
        return false;
      }
      if (onlyOk) {
        const p = liveProbeResults[c.url];
        if (!p?.ok && c.url !== channel?.url) return false;
      }
      return true;
    });
  }, [list, searchKw, onlyOk, liveProbeResults, channel?.url]);

  const visibleChannels = useMemo(
    () => filteredChannels.slice(0, visibleLimit),
    [filteredChannels, visibleLimit]
  );

  const probeVisibleBatch = useCallback(async () => {
    if (probing) return;
    const targets = visibleChannels
      .map((c) => c.url)
      .filter((u, i, arr) => arr.indexOf(u) === i && !liveProbeResults[u])
      .slice(0, 24);
    if (targets.length === 0) return;
    probeAbortRef.current?.abort();
    const ctrl = new AbortController();
    probeAbortRef.current = ctrl;
    setProbing(true);
    try {
      await api.liveProbeStream(
        targets,
        (r) => {
          useAppStore.getState().setLiveProbeResults({
            [r.url]: {
              ok: r.ok,
              ms: r.ms,
              level: r.level,
              error: r.error,
              codec: r.codec,
              timedOut: r.timedOut,
              kbps: r.kbps,
              timestamp: Date.now(),
            },
          });
        },
        ctrl.signal
      );
    } catch {
      /* 忽略取消或网络异常 */
    } finally {
      if (probeAbortRef.current === ctrl) probeAbortRef.current = null;
      setProbing(false);
    }
  }, [probing, visibleChannels, liveProbeResults]);

  return (
    <div className="fixed inset-0 flex flex-col bg-surface overflow-hidden select-none outline-none focus:outline-none">
      {/* 无头顶栏（摸鱼小窗模式下隐藏） */}
      <header
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, input')) return;
          if (e.button === 0) startNativePopupDrag('live');
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button, input')) return;
          toggleMaximizePlayerWindow('live');
        }}
        className={cn(
          'shrink-0 h-11 px-3 flex items-center justify-between gap-2 border-b border-line bg-surface-raised cursor-grab active:cursor-grabbing',
          miniMode && 'hidden'
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 shadow-[0_0_8px_rgba(52,211,153,0.7)]" />
          <h1 className="text-sm font-bold text-content truncate">{channel?.name || '电视直播'}</h1>
          {channel?.group && (
            <span className="hidden sm:inline-flex tag bg-chip text-muted shrink-0">{channel.group}</span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {list.length > 1 && (
            <>
              <button type="button" onClick={() => switchOffset(-1)} className="btn-ghost btn-sm text-xs !px-2">
                上台
              </button>
              <button type="button" onClick={() => switchOffset(1)} className="btn-ghost btn-sm text-xs !px-2">
                下台
              </button>
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                className={cn('btn-ghost btn-sm text-xs !px-2', sidebarOpen && 'bg-chip text-content')}
              >
                频道栏
              </button>
            </>
          )}
          <button
            type="button"
            onClick={togglePinned}
            className={cn('btn-ghost btn-sm text-xs !px-2', pinned && 'bg-accent/20 text-accent font-medium')}
            title={pinned ? '取消窗口置顶' : '窗口置顶'}
          >
            {pinned ? '已置顶' : '置顶'}
          </button>
          <button
            type="button"
            onClick={enterMini}
            className="btn-ghost btn-sm text-xs !px-2"
            title="切换为精简小窗（摸鱼小窗），可自由拖动缩放与置顶"
          >
            摸鱼小窗
          </button>
          <span className="mx-0.5 h-4 w-px bg-line/70" aria-hidden />
          <WindowControls
            onMinimize={() => minimizePlayerWindow('live')}
            onMaximize={() => toggleMaximizePlayerWindow('live')}
            onClose={() => closePlayerWindow('live')}
          />
        </div>
      </header>

      <div className="flex-1 min-h-0 flex flex-row overflow-hidden bg-black">
        <div
          onMouseMove={miniMode ? pokeHover : undefined}
          onMouseEnter={miniMode ? () => setMiniHover(true) : undefined}
          onMouseLeave={miniMode ? () => setMiniHover(false) : undefined}
          className="relative flex-1 min-w-0 h-full bg-black overflow-hidden"
        >
          {miniMode && (
            <div
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest('button')) return;
                if (e.button === 0) startNativePopupDrag('live');
              }}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest('button')) return;
                restoreBig();
              }}
              className={cn(
                'absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-2 px-2.5 py-1.5 bg-gradient-to-b from-black/85 via-black/50 to-transparent cursor-grab active:cursor-grabbing transition-opacity duration-150',
                miniHover ? 'opacity-100' : 'opacity-0 pointer-events-none'
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-accent text-on-accent">
                  摸鱼小窗
                </span>
                <span className="text-xs font-medium text-white truncate">{channel?.name || '直播'}</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={togglePinned}
                  className={cn(
                    'px-1.5 py-0.5 rounded text-[11px]',
                    pinned ? 'bg-accent text-on-accent font-medium' : 'bg-white/15 hover:bg-white/25 text-white'
                  )}
                >
                  {pinned ? '已置顶' : '置顶'}
                </button>
                <button
                  type="button"
                  onClick={restoreBig}
                  className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-accent text-[11px] text-white"
                >
                  恢复大窗
                </button>
                <button
                  type="button"
                  onClick={() => closePlayerWindow('live')}
                  className="p-1 rounded bg-white/15 hover:bg-danger-solid text-white"
                >
                  <Icon name="close" className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {channel ? (
            <LivePlayer
              url={channel.url}
              title={channel.name}
              volumeBoost={volumeBoost}
              onPrevChannel={list.length > 1 ? () => switchOffset(-1) : undefined}
              onNextChannel={list.length > 1 ? () => switchOffset(1) : undefined}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-faint text-sm">
              请从主界面选择一个直播频道
            </div>
          )}
        </div>

        {/* 右侧可折叠频道切换栏（带搜索、仅看可用、测速延迟显示与分页，万级频道不卡顿） */}
        {!miniMode && sidebarOpen && list.length > 1 && (
          <aside className="w-[275px] shrink-0 border-l border-line bg-surface-raised/80 flex flex-col h-full overflow-hidden">
            <div className="shrink-0 p-2.5 border-b border-line/60 space-y-2">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-semibold text-content tabular-nums">
                  频道列表（{filteredChannels.length}）
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setOnlyOk((v) => !v);
                      setVisibleLimit(100);
                    }}
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[10px] transition-colors',
                      onlyOk ? 'bg-emerald-500/20 text-emerald-400 font-medium' : 'bg-chip text-muted hover:text-content'
                    )}
                    title="只显示已测通的可用频道"
                  >
                    仅可用
                  </button>
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void probeVisibleBatch()}
                    className="px-1.5 py-0.5 rounded text-[10px] bg-accent/15 text-accent hover:bg-accent/25 disabled:opacity-50"
                    title="测速当前列表前 24 个未测频道"
                  >
                    {probing ? '测速中…' : '测速'}
                  </button>
                </div>
              </div>
              <input
                type="text"
                value={searchKw}
                onChange={(e) => {
                  setSearchKw(e.target.value);
                  setVisibleLimit(100);
                }}
                placeholder="筛选频道名称或分类..."
                className="w-full h-7 px-2.5 rounded-lg bg-chip border border-line/60 text-xs text-content placeholder:text-faint focus:outline-none focus:border-accent/60"
              />
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin p-2 space-y-1">
              {visibleChannels.map((c) => {
                const active = c.url === channel?.url;
                const probe = liveProbeResults[c.url];
                const slow = isSlowSource(probe) || (probe?.ok && (probe.ms ?? 0) > 2000);
                const dotCls = !probe
                  ? 'bg-faint/35'
                  : probe.ok
                    ? slow
                      ? 'bg-warning-solid'
                      : 'bg-success-solid'
                    : 'bg-danger-solid';
                const speedCls = !probe
                  ? 'text-faint'
                  : probe.ok
                    ? slow
                      ? 'text-warning'
                      : 'text-success'
                    : 'text-danger';
                const speedText = !probe
                  ? ''
                  : probe.ok
                    ? isSlowSource(probe)
                      ? '限速'
                      : typeof probe.ms === 'number'
                        ? probe.ms >= 1000
                          ? `${(probe.ms / 1000).toFixed(1)}s`
                          : `${probe.ms}ms`
                        : '可用'
                    : probe.timedOut
                      ? '超时'
                      : '失效';

                return (
                  <button
                    key={`${c.id}_${c.url}`}
                    type="button"
                    onClick={() => setState({ channel: c, list })}
                    className={cn(
                      'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors',
                      active
                        ? 'bg-accent/20 text-accent font-semibold'
                        : 'text-muted hover:text-content hover:bg-hover'
                    )}
                    title={c.name}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', dotCls)} aria-hidden />
                      <span className="truncate">{c.name}</span>
                    </span>
                    {speedText && (
                      <span className={cn('shrink-0 text-[10px] font-mono tabular-nums', speedCls)}>
                        {speedText}
                      </span>
                    )}
                  </button>
                );
              })}

              {filteredChannels.length > visibleLimit && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((n) => n + 100)}
                  className="w-full py-1.5 mt-1 rounded-lg bg-chip hover:bg-hover text-[11px] text-muted hover:text-content transition-colors"
                >
                  加载更多（还有 {filteredChannels.length - visibleLimit} 个）
                </button>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

/** 独立短剧竖屏大窗 ↔ 摸鱼小窗（支持置顶切换、边缘缩放、上下部/选集/换源） */
function StandaloneShortsWindow() {
  const adFilter = useAppStore((s) => s.adFilter);
  const [state, setState] = useState<ShortsPopupState | null>(() => readShortsPopupState());
  const [epIdx, setEpIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const [miniMode, setMiniMode] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [miniHover, setMiniHover] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pokeHover = useCallback(() => {
    setMiniHover(true);
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setMiniHover(false), 2000);
  }, []);

  useEffect(() => () => { if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current); }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(SHORTS_SYNC_CHANNEL);
    ch.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; payload?: ShortsPopupState };
      if (msg?.type === 'select-short' && msg.payload?.item) {
        setState(msg.payload);
        setEpIdx(0);
      }
    };
    return () => ch.close();
  }, []);

  const item = state?.item;
  const episodes = item?.episodes && item.episodes.length > 0 ? item.episodes : item?.videoUrl ? [item.videoUrl] : [];
  const currentUrl = episodes[epIdx] || item?.videoUrl || '';

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !currentUrl) return;
    const resolved = resolvePlayableMediaUrl(currentUrl, false);
    const fallbackUrl = resolved.proxied ? currentUrl : buildAccelProxyUrl(currentUrl);
    let fallbackUsed = false;

    const onPlay = () => setPaused(false);
    const onPause = () => setPaused(true);
    const onEnded = () => {
      if (epIdx + 1 < episodes.length) {
        setEpIdx((i) => i + 1);
      }
    };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);

    const mount = (src: string) => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      if (isNativeDirectMediaUrl(src) || !Hls.isSupported()) {
        video.src = src;
        video.load();
        video.play().catch(() => {});
        return;
      }
      const hls = new Hls({
        enableWorker: true,
        loader: createHlsLoader(Hls, { blockAd: adFilter }),
      });
      hlsRef.current = hls;
      hls.loadSource(src);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (!fallbackUsed) {
          fallbackUsed = true;
          mount(fallbackUrl);
        }
      });
    };
    mount(resolved.url);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [currentUrl, adFilter, epIdx, episodes.length]);

  const togglePinned = () => {
    setPinned((prev) => {
      const next = !prev;
      setPlayerWindowTopmost(next, 'shorts');
      return next;
    });
  };

  const enterMini = () => {
    setMiniMode(true);
    setPinned(true);
    pokeHover();
    resizePlayerWindow({ id: 'shorts', width: 260, height: 440, topmost: true, title: item?.title || '短剧' });
  };

  const restoreBig = () => {
    setMiniMode(false);
    setPinned(false);
    resizePlayerWindow({ id: 'shorts', width: 460, height: 760, topmost: false, title: item?.title || '短剧' });
  };

  const switchShort = (delta: 1 | -1) => {
    if (!state || state.list.length < 2) return;
    const nextIdx = (state.index + delta + state.list.length) % state.list.length;
    setState({ ...state, index: nextIdx, item: state.list[nextIdx] });
    setEpIdx(0);
  };

  return (
    <div className="fixed inset-0 flex flex-col bg-black overflow-hidden select-none outline-none focus:outline-none">
      {/* 无头顶栏（摸鱼小窗下隐藏） */}
      <header
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          if (e.button === 0) startNativePopupDrag('shorts');
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          toggleMaximizePlayerWindow('shorts');
        }}
        className={cn(
          'shrink-0 h-10 px-2.5 flex items-center justify-between gap-1.5 border-b border-line/60 bg-surface-raised cursor-grab active:cursor-grabbing',
          miniMode && 'hidden'
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-accent/20 text-accent">
            短剧
          </span>
          <span className="text-xs font-semibold text-content truncate">{item?.title || '热门短剧'}</span>
          {episodes.length > 1 && (
            <span className="shrink-0 text-[10px] text-faint tabular-nums">
              {epIdx + 1}/{episodes.length}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={togglePinned}
            className={cn('px-1.5 py-0.5 rounded text-[11px]', pinned ? 'bg-accent/20 text-accent font-medium' : 'text-muted hover:text-content hover:bg-hover')}
          >
            {pinned ? '已置顶' : '置顶'}
          </button>
          <button
            type="button"
            onClick={enterMini}
            className="px-1.5 py-0.5 rounded text-[11px] text-muted hover:text-content hover:bg-hover"
            title="切换为精简小窗（摸鱼小窗）"
          >
            摸鱼小窗
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-line/70" aria-hidden />
          <WindowControls
            compact
            onMinimize={() => minimizePlayerWindow('shorts')}
            onMaximize={() => toggleMaximizePlayerWindow('shorts')}
            onClose={() => closePlayerWindow('shorts')}
          />
        </div>
      </header>

      <div
        onMouseMove={miniMode ? pokeHover : undefined}
        onMouseEnter={miniMode ? () => setMiniHover(true) : undefined}
        onMouseLeave={miniMode ? () => setMiniHover(false) : undefined}
        className="relative flex-1 min-h-0 w-full bg-black overflow-hidden"
      >
        {miniMode && (
          <div
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              if (e.button === 0) startNativePopupDrag('shorts');
            }}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              restoreBig();
            }}
            className={cn(
              'absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-1 px-2 py-1.5 bg-gradient-to-b from-black/85 via-black/50 to-transparent cursor-grab active:cursor-grabbing transition-opacity duration-150',
              miniHover || paused ? 'opacity-100' : 'opacity-0 pointer-events-none'
            )}
          >
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-accent text-on-accent shrink-0">
              摸鱼小窗
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={togglePinned}
                className={cn('px-1.5 py-0.5 rounded text-[10px]', pinned ? 'bg-accent text-on-accent' : 'bg-white/15 text-white')}
              >
                {pinned ? '已置顶' : '置顶'}
              </button>
              <button
                type="button"
                onClick={restoreBig}
                className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-accent text-[10px] text-white"
              >
                大窗
              </button>
              <button
                type="button"
                onClick={() => closePlayerWindow('shorts')}
                className="p-0.5 rounded bg-white/15 hover:bg-danger-solid text-white"
              >
                <Icon name="close" className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}

        <video
          ref={videoRef}
          playsInline
          controls
          className="w-full h-full object-contain bg-black"
        />
      </div>

      {!miniMode && (
        <div className="shrink-0 px-3 py-2 border-t border-line/60 bg-surface-raised flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            {episodes.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={epIdx <= 0}
                  onClick={() => setEpIdx((i) => Math.max(0, i - 1))}
                  className="btn-ghost btn-sm text-xs !px-2 disabled:opacity-40"
                >
                  上集
                </button>
                <button
                  type="button"
                  disabled={epIdx >= episodes.length - 1}
                  onClick={() => setEpIdx((i) => Math.min(episodes.length - 1, i + 1))}
                  className="btn-ghost btn-sm text-xs !px-2 disabled:opacity-40"
                >
                  下集
                </button>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {state && state.list.length > 1 && (
              <>
                <button type="button" onClick={() => switchShort(-1)} className="btn-ghost btn-sm text-xs !px-2">
                  上一部
                </button>
                <button type="button" onClick={() => switchShort(1)} className="btn-ghost btn-sm text-xs !px-2">
                  下一部
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 独立摸鱼小窗（承载 MV 等其余独立小窗视频） */
function StandaloneMiniVideo({ channel }: { channel: MiniPlayerMode }) {
  const adFilter = useAppStore((s) => s.adFilter);
  const [session, setSession] = useState<MiniPlayerSession | null>(() => readMiniPopupSession(channel));
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [hovered, setHovered] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const popupId = channel === 'live' ? 'live' : 'vod';

  const pokeHover = () => {
    setHovered(true);
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => setHovered(false), 2200);
  };

  useEffect(() => {
    pokeHover();
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(MINI_SYNC_CHANNEL);
    ch.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; session?: MiniPlayerSession };
      if (msg?.type === 'update-mini' && msg.session && msg.session.mode === channel) {
        setSession(msg.session);
      }
    };
    return () => ch.close();
  }, [channel]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !session?.url) return;

    const rawUrl = session.url;
    const isLive = session.mode === 'live';
    const proxyPrefix = isLive ? '/api/live/stream?url=' : '/api/proxy?url=';
    const buildProxy = (u: string) =>
      isLive ? `${proxyPrefix}${encodeURIComponent(u)}` : buildAccelProxyUrl(u);
    const liveUseProxy = Boolean(session.proxyPlayback) || shouldDefaultProxyPlayback();
    const resolved = isLive
      ? {
          url: liveUseProxy && !rawUrl.startsWith('/api/') ? buildProxy(rawUrl) : rawUrl,
          proxied: liveUseProxy || rawUrl.startsWith('/api/'),
        }
      : resolvePlayableMediaUrl(rawUrl, Boolean(session.proxyPlayback));

    const startUrl = resolved.url;
    const fallbackUrl = session.proxyPlayback ? null : resolved.proxied ? rawUrl : buildProxy(rawUrl);
    let fallbackUsed = false;
    let restored = false;
    const seekTarget = !isLive ? Math.max(0, session.currentTime || 0) : 0;

    const onLoadedMeta = () => {
      if (!isLive && !restored && seekTarget > 1 && Number.isFinite(video.duration) && seekTarget < video.duration - 1) {
        try {
          video.currentTime = seekTarget;
        } catch { /* 忽略 */ }
      }
      restored = true;
      video.play().catch(() => {});
    };
    const onPlay = () => setPaused(false);
    const onPause = () => setPaused(true);

    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);

    const mountSource = (srcUrl: string) => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
      if (isNativeDirectMediaUrl(srcUrl) || !Hls.isSupported()) {
        video.src = srcUrl;
        video.load();
        video.play().catch(() => {});
        return;
      }
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: isLive,
        loader: createHlsLoader(Hls, { blockAd: !isLive && adFilter }),
      });
      hlsRef.current = hls;
      hls.loadSource(srcUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (!fallbackUsed && fallbackUrl) {
          fallbackUsed = true;
          mountSource(fallbackUrl);
        }
      });
    };

    mountSource(startUrl);
    return () => {
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [session, adFilter]);

  const handleClose = () => {
    clearMiniPopupSession(channel);
    closePlayerWindow(popupId);
  };

  const handleExpand = () => {
    if (!session) return;
    if (session.mode === 'vod' && session.watchHref.startsWith('/watch')) {
      const curSec = Math.floor(videoRef.current?.currentTime ?? session.currentTime ?? 0);
      const href = appendStandaloneParam(session.watchHref);
      const urlWithPos = curSec > 2 && !href.includes('position=') ? `${href}&position=${curSec}` : href;
      openPlayerWindow({
        id: 'vod',
        url: urlWithPos,
        title: session.title,
        width: 1180,
        height: 680,
        topmost: false,
      });
      handleClose();
      return;
    }
    focusMainWindow();
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  };

  const togglePinned = () => {
    setPinned((prev) => {
      const next = !prev;
      setPlayerWindowTopmost(next, popupId);
      return next;
    });
  };

  return (
    <div
      onMouseMove={pokeHover}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative w-screen h-screen bg-black overflow-hidden select-none outline-none focus:outline-none"
    >
      <video
        ref={videoRef}
        playsInline
        controls={!hovered}
        className="w-full h-full object-contain bg-black"
        onDoubleClick={togglePlay}
      />

      <div
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          if (e.button === 0) startNativePopupDrag(popupId);
        }}
        className={`absolute top-0 inset-x-0 z-20 flex items-center justify-between gap-2 px-2.5 py-1.5 bg-gradient-to-b from-black/85 via-black/55 to-transparent cursor-grab active:cursor-grabbing transition-opacity duration-150 ${
          hovered || paused ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-accent/90 text-on-accent">
            {session?.badgeLabel || '摸鱼小窗'}
          </span>
          <span className="text-xs font-medium text-white truncate">
            {session?.title || '光影 · 摸鱼小窗'}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={togglePlay}
            className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-[11px] text-white"
            title={paused ? '播放' : '暂停'}
          >
            {paused ? '▶' : '❚❚'}
          </button>
          <button
            type="button"
            onClick={toggleMute}
            className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-[11px] text-white"
            title={muted ? '取消静音' : '静音'}
          >
            {muted ? '🔇' : '🔊'}
          </button>
          <button
            type="button"
            onClick={togglePinned}
            className={cn(
              'px-1.5 py-0.5 rounded text-[11px]',
              pinned ? 'bg-accent text-on-accent font-medium' : 'bg-white/15 hover:bg-white/25 text-white'
            )}
            title={pinned ? '取消置顶' : '置顶'}
          >
            {pinned ? '已置顶' : '置顶'}
          </button>
          <button
            type="button"
            onClick={handleExpand}
            className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-accent text-[11px] text-white"
            title="恢复大窗"
          >
            恢复
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="p-1 rounded bg-white/15 hover:bg-danger-solid text-white"
            title="关闭小窗"
            aria-label="关闭小窗"
          >
            <Icon name="close" className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

function PlayerPopInner() {
  const sp = useSearchParams();
  const mode = sp.get('mode') || 'music';
  const channel: MiniPlayerMode = sp.get('channel') === 'live' ? 'live' : 'vod';

  if (mode === 'live') return <StandaloneLiveWindow />;
  if (mode === 'shorts') return <StandaloneShortsWindow />;
  if (mode === 'mini') return <StandaloneMiniVideo channel={channel} />;
  return <GlobalMusicBar standalone />;
}

export default function PlayerPopPage() {
  return (
    <Suspense fallback={<div className="w-screen h-screen bg-[#0b0e14]" />}>
      <PlayerPopInner />
    </Suspense>
  );
}
