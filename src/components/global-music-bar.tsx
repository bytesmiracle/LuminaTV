'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { resolveTrackWithLxScript } from '@/lib/lx-runner';
import { useMusicStore } from '@/lib/music-store';
import { isKnownTrialAudioUrl, MUSIC_PLATFORM_LABELS } from '@/lib/music-providers';
import { useToast } from './toast';
import { Icon } from './icon';
import { cn, formatTime } from '@/lib/utils';

/**
 * 全局跨页常驻音乐播放器（左下角胶囊 + 可展开同步滚动 LRC 歌词）：
 * - 切到首页/直播/点播/短视频都能持续后台播放；
 * - 停靠左下角，与右下角点播小窗、右上角直播小窗天然互不冲突。
 */
export function GlobalMusicBar() {
  const { toast } = useToast();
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

  const setPlaying = useMusicStore((s) => s.setPlaying);
  const setLoading = useMusicStore((s) => s.setLoading);
  const setResolved = useMusicStore((s) => s.setResolved);
  const setTime = useMusicStore((s) => s.setTime);
  const setVolume = useMusicStore((s) => s.setVolume);
  const cyclePlayMode = useMusicStore((s) => s.cyclePlayMode);
  const playNext = useMusicStore((s) => s.playNext);
  const playPrev = useMusicStore((s) => s.playPrev);
  const setLyricsOpen = useMusicStore((s) => s.setLyricsOpen);
  const stopAndClose = useMusicStore((s) => s.stopAndClose);

  const pathname = usePathname();
  const audioRef = useRef<HTMLAudioElement>(null);
  const lyricsScrollRef = useRef<HTMLDivElement>(null);
  const activeLyricRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ offsetX: number; offsetY: number; width: number; height: number } | null>(null);
  const hasCustomPosRef = useRef(false);
  const autoSkipCountRef = useRef(0);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [lyricsPlacement, setLyricsPlacement] = useState<{ above: boolean; maxHeight: number }>({
    above: true,
    maxHeight: 288,
  });
  const [seekingTime, setSeekingTime] = useState<number | null>(null);
  const [audioBuffering, setAudioBuffering] = useState(false);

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

  /** 默认停靠：在 /music 宽屏桌面端（>=1280px）自动对齐到顶部横幅右侧预留位；平板及其他页面默认左下角 */
  const syncDefaultDock = useCallback(() => {
    if (hasCustomPosRef.current) return;
    if (typeof window === 'undefined') return;
    if (pathname === '/music' && window.innerWidth >= 1280) {
      const dock = document.querySelector<HTMLElement>('[data-music-hero-dock]');
      if (dock) {
        const rect = dock.getBoundingClientRect();
        if (rect.width >= 300) {
          const barW = Math.min(500, window.innerWidth - 24);
          const barH = boxRef.current?.offsetHeight || 98;
          const x = Math.max(16, Math.min(window.innerWidth - barW - 12, rect.right - barW));
          const y = Math.max(72, rect.top + Math.max(0, (rect.height - barH) / 2));
          setPos({ x, y });
          return;
        }
      }
    }
    setPos(null);
  }, [pathname]);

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

  const startDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, a')) return;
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
  }, []);

  // 解析当前曲目音频链接 + 封面 + LRC 歌词
  useEffect(() => {
    if (!currentTrack) {
      setAudioBuffering(false);
      return;
    }
    if (currentTrack.directUrl) {
      const proxied = `/api/music/url?stream=1&playUrl=${encodeURIComponent(currentTrack.directUrl)}`;
      setAudioBuffering(true);
      setResolved({ url: proxied, cover: currentTrack.coverUrl, br: 'LIVE', lyrics: [] });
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
  ]);

  // 同步 audio 播放/暂停与音量
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
  }, [volume]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !resolvedUrl) return;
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
  }, [resolvedUrl, playing]);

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

  if (!currentTrack) return null;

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

  return (
    <div
      ref={boxRef}
      style={pos ? { left: `${pos.x}px`, top: `${pos.y}px` } : { left: '16px', bottom: '16px' }}
      className="fixed z-[58] w-[min(500px,calc(100vw-24px))]"
    >
      <audio
        ref={audioRef}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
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

      {/* 展开的同步滚动 LRC 歌词面板：固定顶部标题栏不随歌词滚动，空间不足自动向下弹出 */}
      {lyricsOpen && (
        <div
          style={{ maxHeight: `${lyricsPlacement.maxHeight}px` }}
          className={cn(
            'absolute left-0 right-0 flex flex-col rounded-2xl border border-line/80 bg-surface-raised/95 backdrop-blur-md shadow-2xl overflow-hidden',
            lyricsPlacement.above ? 'bottom-full mb-2' : 'top-full mt-2'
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

      {/* 主悬浮音乐控制条 */}
      <div className="rounded-2xl border border-line/80 bg-surface-raised/95 backdrop-blur-md shadow-[0_18px_45px_-12px_rgba(0,0,0,0.75)] overflow-hidden">
        <div
          onPointerDown={startDrag}
          title="按住空白处可自由拖动音乐播放器位置"
          className="px-3.5 pt-2.5 pb-1.5 flex items-center gap-2.5 cursor-grab active:cursor-grabbing select-none touch-none"
        >
          {/* 封面 */}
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

          {/* 曲目信息 + 实时单行歌词预览 */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-content truncate">{currentTrack.name}</span>
              <span className="text-[11px] text-faint truncate">· {currentTrack.artist}</span>
              <span className="shrink-0 text-[10px] px-1 py-0.5 rounded bg-chip text-faint">
                {resolvedBr ? (resolvedBr === '999' || resolvedBr === '740' ? 'FLAC' : resolvedBr) : MUSIC_PLATFORM_LABELS[currentTrack.source]}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLyricsOpen(!lyricsOpen)}
              title="点击展开/收起完整同步歌词"
              className="mt-0.5 block w-full text-left text-[11px] truncate text-accent/90 hover:text-accent transition-colors"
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
              className="hidden sm:inline-flex px-1.5 py-1 rounded text-[10px] text-muted hover:text-content hover:bg-hover"
              title="切换循环模式"
            >
              {playMode === 'list' ? '列表' : playMode === 'single' ? '单曲' : '随机'}
            </button>
            <button
              type="button"
              onClick={() => setLyricsOpen(!lyricsOpen)}
              className={cn(
                'px-2 py-1 rounded-md text-[11px] font-medium transition-colors',
                lyricsOpen ? 'bg-accent text-on-accent shadow-sm' : 'bg-chip text-muted hover:text-content hover:bg-hover'
              )}
              title="展开/收起同步歌词"
            >
              歌词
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
              onClick={stopAndClose}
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
          <div className="px-3.5 pb-2.5 flex items-center gap-2.5">
            <span className="text-[11px] text-muted tabular-nums w-9 text-right shrink-0">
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
            <span className="text-[11px] text-faint tabular-nums w-9 shrink-0">
              {formatTime(duration)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
