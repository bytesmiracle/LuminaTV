'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { resolveTrackWithLxScript } from '@/lib/lx-runner';
import { useMusicStore } from '@/lib/music-store';
import { isKnownTrialAudioUrl, MUSIC_PLATFORM_LABELS } from '@/lib/music-providers';
import {
  closePlayerWindow,
  focusMainWindow,
  isDesktopApp,
  MUSIC_SYNC_CHANNEL,
  openPlayerWindow,
  readMusicHandoff,
  resizePlayerWindow,
  saveMusicHandoff,
  setPlayerWindowTopmost,
  startNativePopupDrag,
} from '@/lib/desktop-window';
import { useToast } from './toast';
import { Icon } from './icon';
import { MusicSpectrum, useAudioSpectrumPublisher, useSpectrumStyle } from './music-spectrum';
import { cn, formatTime } from '@/lib/utils';

/**
 * 全局跨页常驻音乐播放器（支持完整模式、单行简洁小条、以及桌面端独立无头置顶窗口）：
 * - 切到首页/直播/点播/短视频或主界面关到托盘都能持续后台播放；
 * - 独立窗口模式通过 BroadcastChannel 与主界面同步切歌且杜绝双声道重叠。
 */
export function GlobalMusicBar({ standalone = false }: { standalone?: boolean }) {
  const { toast } = useToast();
  const queue = useMusicStore((s) => s.queue);
  const currentIndex = useMusicStore((s) => s.currentIndex);
  const currentTrack = useMusicStore((s) => s.currentTrack);
  const playing = useMusicStore((s) => s.playing);
  const loading = useMusicStore((s) => s.loading);
  const resolvedUrl = useMusicStore((s) => s.resolvedUrl);
  const resolvedCover = useMusicStore((s) => s.resolvedCover);
  const resolvedBr = useMusicStore((s) => s.resolvedBr);
  const lyrics = useMusicStore((s) => s.lyrics);
  const currentTime = useMusicStore((s) => s.currentTime);
  const duration = useMusicStore((s) => s.duration);
  const volume = useMusicStore((s) => s.volume);
  const quality = useMusicStore((s) => s.quality);
  const playMode = useMusicStore((s) => s.playMode);
  const customMusicApi = useMusicStore((s) => s.customMusicApi);
  const lxScripts = useMusicStore((s) => s.lxScripts);
  const activeLxScriptId = useMusicStore((s) => s.activeLxScriptId);
  const lxPriority = useMusicStore((s) => s.lxPriority);
  const lyricsOpen = useMusicStore((s) => s.lyricsOpen);
  const compactMode = useMusicStore((s) => s.compactMode);

  const setPlaying = useMusicStore((s) => s.setPlaying);
  const setLoading = useMusicStore((s) => s.setLoading);
  const setResolved = useMusicStore((s) => s.setResolved);
  const setTime = useMusicStore((s) => s.setTime);
  const setVolume = useMusicStore((s) => s.setVolume);
  const cyclePlayMode = useMusicStore((s) => s.cyclePlayMode);
  const playNext = useMusicStore((s) => s.playNext);
  const playPrev = useMusicStore((s) => s.playPrev);
  const setLyricsOpen = useMusicStore((s) => s.setLyricsOpen);
  const setCompactMode = useMusicStore((s) => s.setCompactMode);
  const stopAndClose = useMusicStore((s) => s.stopAndClose);

  const audioRef = useRef<HTMLAudioElement>(null);
  const lyricsScrollRef = useRef<HTMLDivElement>(null);
  const activeLyricRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ offsetX: number; offsetY: number; width: number; height: number } | null>(null);
  const hasCustomPosRef = useRef(false);
  const autoSkipCountRef = useRef(0);
  const prefetchedMapRef = useRef<
    Map<
      string,
      {
        url: string;
        br?: string;
        coverUrl?: string;
        lyrics: Array<{ time: number; text: string }>;
        ts: number;
      }
    >
  >(new Map());
  const pendingSeekRef = useRef<number | null>(null);
  const lastBroadcastTrackKeyRef = useRef('');
  const [delegatedToPopup, setDelegatedToPopup] = useState(false);
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  pinnedRef.current = pinned;
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [lyricsPlacement, setLyricsPlacement] = useState<{ above: boolean; maxHeight: number }>({
    above: true,
    maxHeight: 288,
  });
  const [seekingTime, setSeekingTime] = useState<number | null>(null);
  const [audioBuffering, setAudioBuffering] = useState(false);
  const { style: spectrumStyle, label: spectrumLabel, cycleStyle: cycleSpectrumStyle } = useSpectrumStyle();

  // 实时从 <audio> 采样 FFT 音频频谱，并节流广播给主窗口音乐大厅的当前播放行
  useAudioSpectrumPublisher(audioRef, Boolean(playing && currentTrack && (standalone || !delegatedToPopup)));

  const updateLyricsPlacement = useCallback(() => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect) return;
    const spaceAbove = rect.top - 12;
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const needed = 300;
    const above = spaceAbove >= needed || (spaceAbove >= 190 && spaceAbove >= spaceBelow);
    const avail = above ? spaceAbove : spaceBelow;
    setLyricsPlacement({
      above,
      maxHeight: Math.max(150, Math.min(288, Math.floor(avail))),
    });
  }, []);

  /** 默认停靠：统一放在页面中下部（底部居中），拖拽后记住自定义坐标 */
  const syncDefaultDock = useCallback(() => {
    if (hasCustomPosRef.current) return;
    setPos(null);
  }, []);

  useEffect(() => {
    syncDefaultDock();
    const t = window.setTimeout(syncDefaultDock, 120);
    const clampCustomPos = () => {
      if (!hasCustomPosRef.current) return;
      const rect = boxRef.current?.getBoundingClientRect();
      const barW = rect?.width || Math.min(500, window.innerWidth - 24);
      const barH = rect?.height || 98;
      setPos((prev) => {
        if (!prev) return prev;
        const maxX = Math.max(8, window.innerWidth - barW - 8);
        const maxY = Math.max(8, window.innerHeight - barH - 8);
        const nx = Math.min(maxX, Math.max(8, prev.x));
        const ny = Math.min(maxY, Math.max(8, prev.y));
        return nx === prev.x && ny === prev.y ? prev : { x: nx, y: ny };
      });
    };
    let resizeTimer: number | null = null;
    const onResize = () => {
      syncDefaultDock();
      clampCustomPos();
      updateLyricsPlacement();
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(clampCustomPos, 140);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.clearTimeout(t);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, [syncDefaultDock, updateLyricsPlacement, currentTrack]);

  useEffect(() => {
    if (lyricsOpen) updateLyricsPlacement();
  }, [lyricsOpen, pos, updateLyricsPlacement]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const maxX = Math.max(8, window.innerWidth - d.width - 8);
      const maxY = Math.max(8, window.innerHeight - d.height - 8);
      hasCustomPosRef.current = true;
      setPos({
        x: Math.min(maxX, Math.max(8, e.clientX - d.offsetX)),
        y: Math.min(maxY, Math.max(8, e.clientY - d.offsetY)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  const popOutMusicWindow = useCallback(() => {
    const state = useMusicStore.getState();
    if (!state.currentTrack) return;
    const curSec = audioRef.current?.currentTime ?? state.currentTime ?? 0;
    saveMusicHandoff({
      track: state.currentTrack,
      queue: state.queue,
      currentIndex: state.currentIndex,
      currentTime: Number.isFinite(curSec) ? curSec : 0,
      playing: state.playing,
      compactMode: state.compactMode,
      savedAt: Date.now(),
    });
    if (!isDesktopApp()) return;
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setDelegatedToPopup(true);
    lastBroadcastTrackKeyRef.current = `${state.currentTrack.source}:${state.currentTrack.id}`;
    const width = state.compactMode ? 430 : 580;
    const height = state.compactMode ? 52 : state.lyricsOpen ? 420 : 92;
    openPlayerWindow({
      id: 'music',
      url: '/player-pop?mode=music',
      title: `♪ ${state.currentTrack.name}`,
      width,
      height,
      topmost: true,
    });
  }, []);

  // 独立音乐窗口生命周期：挂载恢复交接快照、跨窗口 BroadcastChannel 同步切歌与自动调窗尺寸
  useEffect(() => {
    if (!standalone) return;
    const handoff = readMusicHandoff();
    if (handoff?.track) {
      if (handoff.compactMode !== undefined) {
        useMusicStore.getState().setCompactMode(handoff.compactMode);
      }
      pendingSeekRef.current = handoff.currentTime > 1 ? handoff.currentTime : null;
      useMusicStore.getState().playTrack(handoff.track, handoff.queue, handoff.currentIndex);
      if (!handoff.playing) {
        useMusicStore.getState().setPlaying(false);
      }
    }
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(MUSIC_SYNC_CHANNEL);
    ch.postMessage({ type: 'popup-alive' });
    ch.onmessage = (e: MessageEvent) => {
      const msg = e.data as {
        type?: string;
        track?: typeof currentTrack;
        queue?: typeof queue;
        currentIndex?: number;
        time?: number;
      };
      if (msg?.type === 'ping') {
        ch.postMessage({ type: 'popup-alive' });
      } else if (msg?.type === 'play-track' && msg.track) {
        pendingSeekRef.current = null;
        useMusicStore.getState().playTrack(msg.track, msg.queue, msg.currentIndex);
      } else if (msg?.type === 'seek' && typeof msg.time === 'number' && Number.isFinite(msg.time)) {
        const el = audioRef.current;
        if (el && Number.isFinite(el.duration) && el.duration > 0) {
          const target = Math.max(0, Math.min(el.duration, msg.time));
          try {
            el.currentTime = target;
            setTime(target, el.duration);
          } catch { /* ignore */ }
        }
      }
    };
    const notifyClose = () => {
      try {
        ch.postMessage({ type: 'popup-closed' });
      } catch { /* 忽略 */ }
    };
    window.addEventListener('beforeunload', notifyClose);
    return () => {
      window.removeEventListener('beforeunload', notifyClose);
      notifyClose();
      ch.close();
    };
  }, [standalone]);

  // 独立音乐窗口切歌 / 解析封面歌词 / 切换播放态后，反向同步给主窗口（高亮行、侧栏封面与同步歌词实时跟随）
  useEffect(() => {
    if (!standalone || !currentTrack) return;
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(MUSIC_SYNC_CHANNEL);
    ch.postMessage({
      type: 'sync-current',
      track: currentTrack,
      currentIndex,
      resolvedCover,
      lyrics,
      playing,
    });
    ch.close();
  }, [standalone, currentTrack, currentIndex, resolvedCover, lyrics, playing]);

  // 独立音乐窗口播放进度节流回传主窗口（供侧栏同步滚动歌词与进度条使用）
  const lastTimeSyncRef = useRef(0);
  useEffect(() => {
    if (!standalone || !currentTrack) return;
    const now = Date.now();
    if (now - lastTimeSyncRef.current < 350 && playing) return;
    lastTimeSyncRef.current = now;
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(MUSIC_SYNC_CHANNEL);
    ch.postMessage({
      type: 'sync-time',
      currentTime,
      duration,
      playing,
    });
    ch.close();
  }, [standalone, currentTrack, currentTime, duration, playing]);

  // 独立音乐窗口仅在简洁/完整/歌词展开变化时调整窗口大小，切换置顶不触发位移或重设尺寸
  useEffect(() => {
    if (!standalone || !currentTrack) return;
    const width = compactMode ? 430 : 580;
    const height = compactMode ? 52 : lyricsOpen ? 420 : 92;
    resizePlayerWindow({
      id: 'music',
      width,
      height,
      topmost: pinnedRef.current,
      title: `♪ ${currentTrack.name}`,
    });
  }, [standalone, compactMode, lyricsOpen, currentTrack]);

  const togglePinned = useCallback(() => {
    setPinned((prev) => {
      const next = !prev;
      setPlayerWindowTopmost(next, 'music');
      return next;
    });
  }, []);

  // 主界面监听独立音乐窗口存活状态，以及主界面隐藏到托盘时自动把播放中的音乐交接给独立窗口
  useEffect(() => {
    if (standalone) return;
    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(MUSIC_SYNC_CHANNEL);
      ch.onmessage = (e: MessageEvent) => {
        const msg = e.data as {
          type?: string;
          track?: typeof currentTrack;
          currentIndex?: number;
          resolvedCover?: string | null;
          lyrics?: typeof lyrics;
          playing?: boolean;
          currentTime?: number;
          duration?: number;
        };
        if (msg?.type === 'popup-alive') {
          setDelegatedToPopup(true);
          if (audioRef.current) audioRef.current.pause();
        } else if (msg?.type === 'popup-closed') {
          setDelegatedToPopup(false);
          // 独立音乐窗已关闭：同步停止主界面残留播放态，防止 auto-popout 立刻把窗口重新弹回来
          useMusicStore.getState().stopAndClose();
        } else if (msg?.type === 'sync-current' && msg.track) {
          // 独立窗口切歌回传主窗口：同步高亮行、侧栏封面、歌词与播放状态，同时标记已同步避免回环广播
          const syncKey = `${msg.track.source}:${msg.track.id}:${msg.currentIndex ?? -1}`;
          lastBroadcastTrackKeyRef.current = syncKey;
          const prev = useMusicStore.getState();
          const sameTrack = prev.currentTrack?.id === msg.track.id && prev.currentTrack?.source === msg.track.source;
          useMusicStore.setState({
            currentTrack: msg.track,
            currentIndex: typeof msg.currentIndex === 'number' ? msg.currentIndex : prev.currentIndex,
            resolvedCover: msg.resolvedCover ?? (sameTrack ? prev.resolvedCover : undefined),
            lyrics: Array.isArray(msg.lyrics) ? msg.lyrics : sameTrack ? prev.lyrics : [],
            playing: typeof msg.playing === 'boolean' ? msg.playing : true,
          });
        } else if (msg?.type === 'sync-time') {
          useMusicStore.setState({
            currentTime: typeof msg.currentTime === 'number' ? msg.currentTime : useMusicStore.getState().currentTime,
            duration: typeof msg.duration === 'number' ? msg.duration : useMusicStore.getState().duration,
            ...(typeof msg.playing === 'boolean' ? { playing: msg.playing } : {}),
          });
        }
      };
      ch.postMessage({ type: 'ping' });
    }
    const onMainHiding = () => {
      const state = useMusicStore.getState();
      if (isDesktopApp() && state.currentTrack && state.playing) {
        popOutMusicWindow();
      }
    };
    const onLocalSeek = (ev: Event) => {
      const target = (ev as CustomEvent<{ time?: number }>).detail?.time;
      const el = audioRef.current;
      if (typeof target === 'number' && Number.isFinite(target) && el && Number.isFinite(el.duration) && el.duration > 0) {
        const clamped = Math.max(0, Math.min(el.duration, target));
        try {
          el.currentTime = clamped;
          setTime(clamped, el.duration);
        } catch { /* ignore */ }
      }
    };
    window.addEventListener('lumina:main-hiding', onMainHiding);
    window.addEventListener('lumina:music-seek', onLocalSeek);
    return () => {
      window.removeEventListener('lumina:main-hiding', onMainHiding);
      window.removeEventListener('lumina:music-seek', onLocalSeek);
      ch?.close();
    };
  }, [standalone, popOutMusicWindow]);

  // 桌面版默认自动弹出独立单例音乐窗口（TV 模式下不弹 PC 独立窗，改由客厅大屏音乐舞台直接播控）
  useEffect(() => {
    const onTvChange = () => {
      if (typeof document !== 'undefined' && document.documentElement.dataset.tv === '1') {
        setDelegatedToPopup(false);
      }
    };
    window.addEventListener('lumina:tv-mode-change', onTvChange);
    return () => window.removeEventListener('lumina:tv-mode-change', onTvChange);
  }, []);

  useEffect(() => {
    if (standalone || delegatedToPopup || !currentTrack || !playing) return;
    if (!isDesktopApp()) return;
    popOutMusicWindow();
  }, [standalone, delegatedToPopup, currentTrack, playing, popOutMusicWindow]);

  // 主界面点选新曲目时，若独立音乐窗口已弹出，直接推送切歌指令给独立窗口（避免主窗口重复发声）
  useEffect(() => {
    if (standalone || !delegatedToPopup || !currentTrack) return;
    const key = `${currentTrack.source}:${currentTrack.id}:${currentIndex}`;
    if (lastBroadcastTrackKeyRef.current === key) return;
    lastBroadcastTrackKeyRef.current = key;
    if (audioRef.current) audioRef.current.pause();
    saveMusicHandoff({
      track: currentTrack,
      queue,
      currentIndex,
      currentTime: 0,
      playing: true,
      compactMode,
      savedAt: Date.now(),
    });
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(MUSIC_SYNC_CHANNEL);
      ch.postMessage({ type: 'play-track', track: currentTrack, queue, currentIndex });
      ch.close();
    }
  }, [standalone, delegatedToPopup, currentTrack, queue, currentIndex, compactMode]);

  const startDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button, input, a')) return;
      if (standalone) {
        if (e.button === 0) startNativePopupDrag('music');
        return;
      }
      const rect = boxRef.current?.getBoundingClientRect();
      if (!rect) return;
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
    [standalone]
  );

  // 解析当前曲目音频链接 + 封面 + LRC 歌词（主窗口已交接给独立音乐窗口时不再重复拉取）
  useEffect(() => {
    if (!currentTrack || (!standalone && delegatedToPopup)) {
      setAudioBuffering(false);
      return;
    }
    if (currentTrack.directUrl) {
      const proxied = `/api/music/url?stream=1&allowShort=1&playUrl=${encodeURIComponent(currentTrack.directUrl)}`;
      setAudioBuffering(true);
      setResolved({
        url: proxied,
        cover: currentTrack.coverUrl,
        br: currentTrack.isRadio ? 'LIVE' : 'MP3',
        lyrics: [],
      });
      return;
    }
    // Audius 开放曲库直接组装流代理 URL，省去冗余 HEAD 预检与歌词查询，缩短冷启动耗时
    if (currentTrack.source === 'audius') {
      const streamUrl = `/api/music/url?id=${encodeURIComponent(currentTrack.id)}&source=audius&stream=1`;
      setAudioBuffering(true);
      autoSkipCountRef.current = 0;
      setResolved({ url: streamUrl, cover: currentTrack.coverUrl, br: 'Audius MP3', lyrics: [] });
      return;
    }

    const prefetchKey = `${currentTrack.source}:${currentTrack.id}:${quality}`;
    const cachedNext = prefetchedMapRef.current.get(prefetchKey);
    if (cachedNext && Date.now() - cachedNext.ts < 8 * 60 * 1000) {
      autoSkipCountRef.current = 0;
      setAudioBuffering(true);
      setResolved({
        url: cachedNext.url,
        cover: cachedNext.coverUrl,
        br: cachedNext.br,
        lyrics: cachedNext.lyrics,
      });
      return;
    }

    const controller = new AbortController();
    setLoading(true);

    const requestResolved = async (lxUrl?: string) => {
      const sp = new URLSearchParams({
        id: currentTrack.id,
        source: currentTrack.source,
        br: quality,
        title: currentTrack.name,
        artist: currentTrack.artist,
      });
      if (lxUrl) {
        sp.set('playUrl', lxUrl);
        sp.set('lxResolved', '1');
      } else if (currentTrack.playUrl) {
        sp.set('playUrl', currentTrack.playUrl);
      }
      if (currentTrack.lrcUrl) sp.set('lrcUrl', currentTrack.lrcUrl);
      if (currentTrack.picId) sp.set('picId', currentTrack.picId);
      if (currentTrack.lyricId) sp.set('lyricId', currentTrack.lyricId);
      if (customMusicApi) sp.set('api', customMusicApi);

      const res = await fetch(`/api/music/url?${sp.toString()}`, { signal: controller.signal });
      const data = (await res.json()) as {
        url?: string;
        br?: string;
        coverUrl?: string;
        lyrics?: Array<{ time: number; text: string }>;
        error?: string;
      };
      if (!res.ok || !data.url) {
        throw new Error(data.error || '无法解析音频链接');
      }
      return data;
    };

    const runResolve = async () => {
      const activeScript = lxScripts.find((s) => s.id === activeLxScriptId);
      const canTryLx = Boolean(activeScript);
      const tryLxFirst = canTryLx && (lxPriority || currentTrack.isVip || currentTrack.source === 'kuwo');

      if (tryLxFirst && activeScript) {
        const lxUrl = await resolveTrackWithLxScript(activeScript, currentTrack, quality);
        if (controller.signal.aborted) return;
        if (lxUrl && !isKnownTrialAudioUrl(lxUrl)) {
          try {
            const data = await requestResolved(lxUrl);
            autoSkipCountRef.current = 0;
            setResolved({
              url: data.url!,
              cover: data.coverUrl,
              br: data.br,
              lyrics: data.lyrics ?? [],
            });
            return;
          } catch {
            // 洛雪直链不可达时自动回退内置解析链路
          }
        }
      }

      try {
        const data = await requestResolved();
        autoSkipCountRef.current = 0;
        setResolved({
          url: data.url!,
          cover: data.coverUrl,
          br: data.br,
          lyrics: data.lyrics ?? [],
        });
      } catch (builtInErr) {
        if (controller.signal.aborted) return;
        if (canTryLx && !tryLxFirst && activeScript) {
          const lxUrl = await resolveTrackWithLxScript(activeScript, currentTrack, quality);
          if (controller.signal.aborted) return;
          if (lxUrl && !isKnownTrialAudioUrl(lxUrl)) {
            const data = await requestResolved(lxUrl);
            autoSkipCountRef.current = 0;
            setResolved({
              url: data.url!,
              cover: data.coverUrl,
              br: data.br,
              lyrics: data.lyrics ?? [],
            });
            return;
          }
        }
        throw builtInErr;
      }
    };

    runResolve().catch((err) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const qLen = useMusicStore.getState().queue.length;
      if (qLen > 1 && autoSkipCountRef.current < Math.min(5, qLen - 1)) {
        autoSkipCountRef.current += 1;
        toast(`《${currentTrack.name}》暂无可用音源，已自动跳到下一首`, 'info');
        playNext();
        return;
      }
      autoSkipCountRef.current = 0;
      setLoading(false);
      setPlaying(false);
      toast(err instanceof Error ? err.message : '音频加载失败，请切换音源', 'warning');
    });

    return () => controller.abort();
  }, [
    currentTrack,
    quality,
    customMusicApi,
    lxScripts,
    activeLxScriptId,
    lxPriority,
    setLoading,
    setResolved,
    setPlaying,
    playNext,
    toast,
    standalone,
    delegatedToPopup,
  ]);

  // 当前曲目就绪播放 1.5 秒后，后台静默预解析队列中的下一首（切歌 0ms 秒开 + 歌词同步到位）
  useEffect(() => {
    if (!currentTrack || !resolvedUrl || (!standalone && delegatedToPopup)) return;
    if (playMode === 'single' || queue.length <= 1) return;
    const nextIdx = currentIndex >= 0 ? (currentIndex + 1) % queue.length : 0;
    const nextTrack = queue[nextIdx];
    if (!nextTrack || nextTrack.directUrl || nextTrack.isRadio || nextTrack.source === 'audius') return;
    const nextKey = `${nextTrack.source}:${nextTrack.id}:${quality}`;
    const existing = prefetchedMapRef.current.get(nextKey);
    if (existing && Date.now() - existing.ts < 8 * 60 * 1000) return;

    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const sp = new URLSearchParams({
          id: nextTrack.id,
          source: nextTrack.source,
          br: quality,
          title: nextTrack.name,
          artist: nextTrack.artist,
        });
        if (nextTrack.playUrl) sp.set('playUrl', nextTrack.playUrl);
        if (nextTrack.lrcUrl) sp.set('lrcUrl', nextTrack.lrcUrl);
        if (customMusicApi) sp.set('api', customMusicApi);
        const res = await fetch(`/api/music/url?${sp.toString()}`, { signal: ctrl.signal });
        if (!res.ok) return;
        const data = (await res.json()) as {
          url?: string;
          br?: string;
          coverUrl?: string;
          lyrics?: Array<{ time: number; text: string }>;
        };
        if (data?.url) {
          if (prefetchedMapRef.current.size >= 12) {
            const firstKey = prefetchedMapRef.current.keys().next().value;
            if (firstKey) prefetchedMapRef.current.delete(firstKey);
          }
          prefetchedMapRef.current.set(nextKey, {
            url: data.url,
            br: data.br,
            coverUrl: data.coverUrl,
            lyrics: data.lyrics ?? [],
            ts: Date.now(),
          });
        }
      } catch {
        // 静默忽略预热失败
      }
    }, 1500);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [currentTrack, resolvedUrl, standalone, delegatedToPopup, playMode, queue, currentIndex, quality, customMusicApi]);

  // 同步 audio 播放/暂停与音量
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
  }, [volume]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !resolvedUrl) return;
    if (!standalone && delegatedToPopup) {
      audio.pause();
      return;
    }
    if (audio.getAttribute('src') !== resolvedUrl) {
      setAudioBuffering(true);
      audio.setAttribute('src', resolvedUrl);
      audio.load();
    }
    if (playing) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [resolvedUrl, playing, standalone, delegatedToPopup]);

  // 计算当前高亮歌词行
  const activeLyricIdx = useMemo(() => {
    if (lyrics.length === 0) return -1;
    let idx = 0;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].time <= currentTime + 0.25) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, currentTime]);

  useEffect(() => {
    if (!lyricsOpen || !activeLyricRef.current || !lyricsScrollRef.current) return;
    const container = lyricsScrollRef.current;
    const target = activeLyricRef.current;
    const nextTop = target.offsetTop - container.clientHeight / 2 + target.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
  }, [activeLyricIdx, lyricsOpen]);

  // 桌面版主界面永远不渲染页面内音乐条，全部交由独立单例音乐窗口承载（网页/局域网访问仍保留内置音乐条）
  if (!currentTrack || (!standalone && (delegatedToPopup || isDesktopApp()))) return null;

  const isRadio = Boolean(currentTrack.isRadio);
  const effectiveTime = seekingTime !== null ? seekingTime : currentTime;
  const progressPct = !isRadio && duration > 0 ? Math.min(100, (effectiveTime / duration) * 100) : 0;
  const activeLyricText = activeLyricIdx >= 0 ? lyrics[activeLyricIdx]?.text || '' : '';

  const downloadCurrent = () => {
    if (isRadio) return;
    const sp = new URLSearchParams({
      id: currentTrack.id,
      source: currentTrack.source,
      br: quality,
      title: currentTrack.name,
      artist: currentTrack.artist,
      download: '1',
      filename: `${currentTrack.name} - ${currentTrack.artist}`,
    });
    try {
      if (resolvedUrl.startsWith('/api/music/url?')) {
        const curSp = new URLSearchParams(resolvedUrl.split('?')[1] || '');
        const resolvedPlay = curSp.get('playUrl');
        if (resolvedPlay) sp.set('playUrl', resolvedPlay);
        if (curSp.get('lxResolved') === '1') sp.set('lxResolved', '1');
      } else if (currentTrack.playUrl) {
        sp.set('playUrl', currentTrack.playUrl);
      }
    } catch {
      if (currentTrack.playUrl) sp.set('playUrl', currentTrack.playUrl);
    }
    if (customMusicApi) sp.set('api', customMusicApi);
    const a = document.createElement('a');
    a.href = `/api/music/url?${sp.toString()}`;
    a.download = `${currentTrack.name} - ${currentTrack.artist}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleCloseMusic = () => {
    stopAndClose();
    if (standalone) closePlayerWindow('music');
  };

  return (
    <div
      ref={boxRef}
      data-music-float-bar={standalone ? undefined : '1'}
      style={
        standalone
          ? undefined
          : pos
            ? { left: `${pos.x}px`, top: `${pos.y}px` }
            : { left: '50%', bottom: '16px', transform: 'translateX(-50%)' }
      }
      className={cn(
        standalone
          ? 'w-full h-screen flex flex-col justify-end bg-surface-raised select-none overflow-hidden'
          : compactMode
            ? 'fixed z-[58] w-[min(420px,calc(100vw-24px))]'
            : 'fixed z-[58] w-[min(580px,calc(100vw-24px))]'
      )}
    >
      <audio
        ref={audioRef}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (pendingSeekRef.current !== null && Number.isFinite(el.duration) && el.duration > 1) {
            const target = Math.min(pendingSeekRef.current, el.duration - 1);
            pendingSeekRef.current = null;
            if (target > 0) {
              try {
                el.currentTime = target;
              } catch { /* 忽略 */ }
            }
          }
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setTime(el.currentTime, el.duration);
          }
        }}
        onDurationChange={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setTime(el.currentTime, el.duration);
          }
        }}
        onCanPlay={(e) => {
          setAudioBuffering(false);
          const el = e.currentTarget;
          if (useMusicStore.getState().playing && el.paused) {
            el.play().catch(() => {});
          }
        }}
        onLoadedData={() => setAudioBuffering(false)}
        onPlaying={() => setAudioBuffering(false)}
        onWaiting={() => setAudioBuffering(true)}
        onTimeUpdate={(e) => {
          setAudioBuffering(false);
          if (seekingTime !== null) return;
          const el = e.currentTarget;
          setTime(el.currentTime, Number.isFinite(el.duration) ? el.duration : 0);
        }}
        onEnded={() => {
          setAudioBuffering(false);
          autoSkipCountRef.current = 0;
          if (playMode === 'single') {
            const el = audioRef.current;
            if (el) {
              el.currentTime = 0;
              el.play().catch(() => {});
            }
          } else {
            // 顺序/随机列表连续播放：显式保持 playing=true 并切下一首
            playNext();
          }
        }}
        onError={() => {
          setAudioBuffering(false);
          const qLen = useMusicStore.getState().queue.length;
          if (!resolvedUrl) return;
          if (qLen > 1 && autoSkipCountRef.current < Math.min(5, qLen - 1)) {
            autoSkipCountRef.current += 1;
            playNext();
          } else {
            autoSkipCountRef.current = 0;
            setPlaying(false);
            toast(`《${currentTrack.name}》音频流加载失败，请切换其他曲目或音源`, 'warning');
          }
        }}
        onPlay={() => {
          autoSkipCountRef.current = 0;
          setPlaying(true);
        }}
        onPause={(e) => {
          // 切歌或自然播完时浏览器会同步派发 pause，此时不能把 playing 覆写成 false，否则会打断连续播放
          const el = e.currentTarget;
          if (el.ended || useMusicStore.getState().loading) return;
          setPlaying(false);
        }}
      />

      {/* 展开的同步滚动 LRC 歌词面板：独立窗口内嵌在顶部弹性区，主界面按空间自动向上/下弹出 */}
      {!compactMode && lyricsOpen && (
        <div
          style={standalone ? undefined : { maxHeight: `${lyricsPlacement.maxHeight}px` }}
          className={cn(
            'flex flex-col border border-line/80 bg-surface-raised/95 backdrop-blur-md overflow-hidden',
            standalone
              ? 'flex-1 min-h-0 border-x-0 border-t-0 rounded-none'
              : cn(
                  'absolute left-0 right-0 rounded-2xl shadow-2xl',
                  lyricsPlacement.above ? 'bottom-full mb-2' : 'top-full mt-2'
                )
          )}
        >
          <div className="shrink-0 flex items-center justify-between px-4 py-2.5 border-b border-line/50 text-xs bg-surface-raised/95">
            <span className="font-semibold text-content truncate pr-2">
              {currentTrack.name} · {currentTrack.artist} 同步歌词
            </span>
            <button
              type="button"
              onClick={() => setLyricsOpen(false)}
              className="shrink-0 text-faint hover:text-content px-1.5 py-0.5 rounded hover:bg-hover"
            >
              收起
            </button>
          </div>
          <div ref={lyricsScrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-2 scrollbar-thin">
            {lyrics.length === 0 ? (
              <p className="text-xs text-faint text-center py-6">
                {loading ? '正在匹配歌词...' : isRadio ? '在线广播电台暂无歌词' : '该曲目暂无同步歌词（纯音乐或外语暂无LRC）'}
              </p>
            ) : (
              <div className="relative space-y-1.5 py-2 text-center">
                {lyrics.map((line, i) => (
                  <button
                    key={`${line.time}-${i}`}
                    ref={i === activeLyricIdx ? activeLyricRef : undefined}
                    type="button"
                    onClick={() => {
                      if (audioRef.current && !isRadio) {
                        audioRef.current.currentTime = line.time;
                        setTime(line.time, duration);
                      }
                    }}
                    title="点击跳转到这句歌词"
                    className="block w-full py-0.5 rounded-lg hover:bg-hover/60 transition-colors"
                  >
                    <p
                      className={cn(
                        'text-xs transition-all leading-relaxed',
                        i === activeLyricIdx ? 'text-accent font-semibold text-sm scale-[1.02]' : 'text-muted/75 hover:text-content'
                      )}
                    >
                      {line.text}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 单行简洁小条模式 vs 完整悬浮音乐控制条 */}
      {compactMode ? (
        <div
          onPointerDown={startDrag}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('button, input, a')) return;
            setCompactMode(false);
          }}
          title="按住空白处可拖动，双击或点右侧按钮恢复完整音乐条"
          className={cn(
            'relative overflow-hidden border border-line/80 bg-surface-raised/95 backdrop-blur-md cursor-grab active:cursor-grabbing select-none touch-none',
            standalone ? 'h-full rounded-none border-0 flex items-center' : 'rounded-full shadow-[0_14px_36px_-10px_rgba(0,0,0,0.75)]'
          )}
        >
          <div className="absolute inset-x-0 bottom-0 h-8 pointer-events-none overflow-hidden opacity-30 dark:opacity-35">
            <MusicSpectrum playing={playing} bars={32} />
          </div>
          <div className="relative z-10 w-full px-2.5 py-2 flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setCompactMode(false)}
              title="恢复完整音乐播放器"
              className="shrink-0 w-7 h-7 rounded-full bg-chip border border-line/60 overflow-hidden flex items-center justify-center text-accent text-xs font-bold hover:ring-2 hover:ring-accent/50 transition-all"
            >
              {!currentTrack.isRadio && (resolvedCover || currentTrack.coverUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/music/pic?url=${encodeURIComponent(resolvedCover || currentTrack.coverUrl || '')}&q=${encodeURIComponent(`${currentTrack.name} ${currentTrack.artist}`)}`}
                  alt={currentTrack.name}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <span>♪</span>
              )}
            </button>

            <div className="min-w-0 flex-1 flex items-center gap-1.5">
              <span className="text-xs font-semibold text-content truncate max-w-[45%] shrink-0">
                {currentTrack.name}
              </span>
              <span className="text-xs text-accent/85 truncate min-w-0">
                {activeLyricText || currentTrack.artist}
              </span>
            </div>

            <div className="shrink-0 flex items-center gap-0.5">
              <button
                type="button"
                onClick={playPrev}
                className="p-1 rounded-md text-muted hover:text-content hover:bg-hover text-xs"
                title="上一首"
                aria-label="上一首"
              >
                ⏮
              </button>
              <button
                type="button"
                onClick={() => setPlaying(!playing)}
                className="w-6 h-6 rounded-full bg-accent text-on-accent flex items-center justify-center text-[11px] font-bold hover:opacity-90"
                title={playing ? '暂停' : '播放'}
                aria-label={playing ? '暂停' : '播放'}
              >
                {(loading || audioBuffering) && playing ? (
                  <span className="w-3 h-3 rounded-full border-2 border-on-accent/40 border-t-on-accent animate-spin" />
                ) : playing ? (
                  '❚❚'
                ) : (
                  '▶'
                )}
              </button>
              <button
                type="button"
                onClick={playNext}
                className="p-1 rounded-md text-muted hover:text-content hover:bg-hover text-xs"
                title="下一首"
                aria-label="下一首"
              >
                ⏭
              </button>
              <button
                type="button"
                onClick={() => setCompactMode(false)}
                className="px-1.5 py-0.5 rounded text-[11px] font-medium bg-chip text-muted hover:text-accent hover:bg-hover"
                title="恢复完整音乐播放器"
              >
                展开
              </button>
              {standalone ? (
                <button
                  type="button"
                  onClick={togglePinned}
                  className={cn(
                    'px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors',
                    pinned ? 'bg-accent/20 text-accent' : 'bg-chip text-muted hover:text-content hover:bg-hover'
                  )}
                  title={pinned ? '取消窗口置顶' : '窗口置顶'}
                >
                  {pinned ? '已置顶' : '置顶'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={popOutMusicWindow}
                  className="px-1.5 py-0.5 rounded text-[11px] text-muted hover:text-accent hover:bg-hover"
                  title="弹出独立无头窗口（关闭主界面不中断播放）"
                >
                  独立
                </button>
              )}
              <button
                type="button"
                onClick={handleCloseMusic}
                className="p-1 rounded-md text-muted hover:text-content hover:bg-hover"
                title="停止并关闭音乐播放器"
                aria-label="关闭音乐播放器"
              >
                <Icon name="close" className="w-3 h-3" />
              </button>
            </div>
          </div>
          {!isRadio && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute bottom-0 left-0 right-0 z-20 h-3 flex items-end group cursor-pointer"
              title="点击或拖动调整播放进度"
            >
              <div className="w-full h-[3px] group-hover:h-[5px] bg-chip/70 transition-[height] duration-150 overflow-hidden pointer-events-none">
                <div className="h-full bg-accent transition-[width] duration-75" style={{ width: `${progressPct}%` }} />
              </div>
              <input
                type="range"
                min={0}
                max={duration > 0 ? duration : 100}
                step={0.5}
                value={duration > 0 ? Math.min(duration, effectiveTime) : 0}
                disabled={duration <= 0}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSeekingTime(val);
                  if (audioRef.current && duration > 0) {
                    audioRef.current.currentTime = val;
                    setTime(val, duration);
                  }
                }}
                onPointerUp={() => setSeekingTime(null)}
                onKeyUp={() => setSeekingTime(null)}
                onBlur={() => setSeekingTime(null)}
                aria-label="歌曲播放进度"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
              />
              {duration > 0 && (
                <div
                  className="pointer-events-none absolute bottom-0 w-2.5 h-2.5 rounded-full bg-white border-2 border-accent shadow -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity"
                  style={{ left: `${progressPct}%` }}
                />
              )}
            </div>
          )}
        </div>
      ) : (
        <div
          className={cn(
            'relative border border-line/80 bg-surface-raised/95 backdrop-blur-md overflow-hidden',
            standalone
              ? lyricsOpen
                ? 'rounded-none border-0 shrink-0'
                : 'rounded-none border-0 flex-1 flex flex-col justify-center'
              : 'rounded-2xl shadow-[0_18px_45px_-12px_rgba(0,0,0,0.75)]'
          )}
        >
          <div className="absolute inset-x-0 bottom-0 h-12 pointer-events-none overflow-hidden opacity-30 dark:opacity-35">
            <MusicSpectrum playing={playing} bars={44} />
          </div>
          <div
            onPointerDown={startDrag}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('button, input, a')) return;
              setCompactMode(true);
            }}
            title="按住空白处可拖动，双击或点「精简」缩成单行小条"
            className="relative z-10 px-3.5 pt-2.5 pb-1.5 flex items-center gap-2.5 cursor-grab active:cursor-grabbing select-none touch-none"
          >
            {/* 封面 */}
            {standalone ? (
              <button
                type="button"
                onClick={() => focusMainWindow()}
                className="shrink-0 w-10 h-10 rounded-xl bg-chip border border-line/60 overflow-hidden flex items-center justify-center text-accent font-bold"
                title="唤起主界面"
              >
                {!currentTrack.isRadio && (resolvedCover || currentTrack.coverUrl) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/music/pic?url=${encodeURIComponent(resolvedCover || currentTrack.coverUrl || '')}&q=${encodeURIComponent(`${currentTrack.name} ${currentTrack.artist}`)}`}
                    alt={currentTrack.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span>♪</span>
                )}
              </button>
            ) : (
              <Link
                href="/music"
                className="shrink-0 w-10 h-10 rounded-xl bg-chip border border-line/60 overflow-hidden flex items-center justify-center text-accent font-bold"
                title="回到音乐大厅"
              >
                {!currentTrack.isRadio && (resolvedCover || currentTrack.coverUrl) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/music/pic?url=${encodeURIComponent(resolvedCover || currentTrack.coverUrl || '')}&q=${encodeURIComponent(`${currentTrack.name} ${currentTrack.artist}`)}`}
                    alt={currentTrack.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span>♪</span>
                )}
              </Link>
            )}

          {/* 曲目信息 + 实时单行歌词预览 */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-content truncate">{currentTrack.name}</span>
              <span className="text-xs text-faint truncate">· {currentTrack.artist}</span>
              <span className="shrink-0 text-[11px] px-1 py-0.5 rounded bg-chip text-faint">
                {resolvedBr ? (resolvedBr === '999' || resolvedBr === '740' ? 'FLAC' : resolvedBr) : MUSIC_PLATFORM_LABELS[currentTrack.source]}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLyricsOpen(!lyricsOpen)}
              title="点击展开/收起完整同步歌词"
              className="mt-0.5 block w-full text-left text-xs truncate text-accent/90 hover:text-accent transition-colors"
            >
              {loading
                ? '♪ 正在加载音源与歌词...'
                : audioBuffering && playing
                  ? '♪ 正在缓冲音频流，请稍候...'
                  : isRadio
                    ? '♪ 在线实时广播直播中...'
                    : activeLyricText
                      ? `♪ ${activeLyricText}`
                      : lyrics.length > 0
                        ? `♪ ${lyrics[0].text}`
                        : '点击「歌词」查看歌词'}
            </button>
          </div>

          {/* 播放控制 */}
          <div className="shrink-0 flex items-center gap-1">
            <button
              type="button"
              onClick={playPrev}
              className="p-1.5 rounded-lg text-muted hover:text-content hover:bg-hover text-xs"
              title="上一首"
              aria-label="上一首"
            >
              ⏮
            </button>
            <button
              type="button"
              onClick={() => setPlaying(!playing)}
              className="w-8 h-8 rounded-full bg-accent text-on-accent flex items-center justify-center text-xs font-bold shadow-sm hover:opacity-90"
              title={loading || audioBuffering ? '缓冲中（点击暂停）' : playing ? '暂停' : '播放'}
              aria-label={playing ? '暂停' : '播放'}
            >
              {(loading || audioBuffering) && playing ? (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-on-accent/40 border-t-on-accent animate-spin" />
              ) : playing ? (
                '❚❚'
              ) : (
                '▶'
              )}
            </button>
            <button
              type="button"
              onClick={playNext}
              className="p-1.5 rounded-lg text-muted hover:text-content hover:bg-hover text-xs"
              title="下一首"
              aria-label="下一首"
            >
              ⏭
            </button>
            <button
              type="button"
              onClick={cyclePlayMode}
              className="inline-flex px-1.5 py-1 rounded text-xs text-muted hover:text-content hover:bg-hover shrink-0"
              title="切换循环模式（顺序 / 单曲 / 随机）"
            >
              {playMode === 'list' ? '顺序' : playMode === 'single' ? '单曲' : '随机'}
            </button>
            <button
              type="button"
              onClick={() => setLyricsOpen(!lyricsOpen)}
              className={cn(
                'px-2 py-1 rounded-md text-xs font-medium transition-colors',
                lyricsOpen ? 'bg-accent text-on-accent shadow-sm' : 'bg-chip text-muted hover:text-content hover:bg-hover'
              )}
              title="展开/收起同步歌词"
            >
              歌词
            </button>
            <button
              type="button"
              onClick={cycleSpectrumStyle}
              className={cn(
                'px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors',
                spectrumStyle !== 'off'
                  ? 'bg-accent/15 text-accent hover:bg-accent/25'
                  : 'bg-chip text-muted hover:text-content hover:bg-hover'
              )}
              title={`切换音频动效（当前：${spectrumLabel}）`}
            >
              动效
            </button>
            {!isRadio && (
              <button
                type="button"
                onClick={downloadCurrent}
                className="p-1.5 rounded-lg text-muted hover:text-accent hover:bg-hover"
                title="下载当前歌曲"
                aria-label="下载当前歌曲"
              >
                <Icon name="download" className="w-3.5 h-3.5" />
              </button>
            )}
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="hidden md:block w-12 accent-amber-500 cursor-pointer"
              aria-label="音量"
              title="音量"
            />
            <button
              type="button"
              onClick={() => setCompactMode(true)}
              className="px-1.5 py-1 rounded-md text-[11px] font-medium bg-chip text-muted hover:text-accent hover:bg-hover"
              title="缩成单行简洁小条"
            >
              精简
            </button>
            {standalone ? (
              <button
                type="button"
                onClick={togglePinned}
                className={cn(
                  'px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors',
                  pinned ? 'bg-accent/20 text-accent' : 'bg-chip text-muted hover:text-content hover:bg-hover'
                )}
                title={pinned ? '取消窗口置顶' : '窗口置顶'}
              >
                {pinned ? '已置顶' : '置顶'}
              </button>
            ) : (
              <button
                type="button"
                onClick={popOutMusicWindow}
                className="px-1.5 py-1 rounded-md text-[11px] font-medium bg-chip text-muted hover:text-accent hover:bg-hover"
                title="弹出独立无头窗口（关闭主界面不中断播放）"
              >
                独立
              </button>
            )}
            <button
              type="button"
              onClick={handleCloseMusic}
              className="p-1 rounded-lg text-muted hover:text-content hover:bg-hover"
              title="停止并关闭音乐条"
              aria-label="关闭音乐播放器"
            >
              <Icon name="close" className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 清晰可见的可拖拽播放进度条与当前/总时长 */}
        {!isRadio && (
          <div className="relative z-10 px-3.5 pb-2.5 flex items-center gap-2.5">
            <span className="text-xs text-muted tabular-nums w-9 text-right shrink-0">
              {formatTime(effectiveTime)}
            </span>
            <div className="relative flex-1 h-4 flex items-center group">
              <div className="w-full h-1.5 rounded-full bg-chip overflow-hidden pointer-events-none">
                <div
                  className="h-full bg-accent rounded-full transition-[width] duration-75"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={duration > 0 ? duration : 100}
                step={0.5}
                value={duration > 0 ? Math.min(duration, effectiveTime) : 0}
                disabled={duration <= 0}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSeekingTime(val);
                  if (audioRef.current && duration > 0) {
                    audioRef.current.currentTime = val;
                    setTime(val, duration);
                  }
                }}
                onPointerUp={() => setSeekingTime(null)}
                onKeyUp={() => setSeekingTime(null)}
                onBlur={() => setSeekingTime(null)}
                aria-label="歌曲播放进度"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
              />
              {duration > 0 && (
                <div
                  className="pointer-events-none absolute w-3 h-3 rounded-full bg-white border-2 border-accent shadow-md -translate-x-1/2 opacity-90 group-hover:scale-125 transition-transform"
                  style={{ left: `${progressPct}%` }}
                />
              )}
            </div>
            <span className="text-xs text-faint tabular-nums w-9 shrink-0">
              {formatTime(duration)}
            </span>
          </div>
        )}
        </div>
      )}
    </div>
  );
}
