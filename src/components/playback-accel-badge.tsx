'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { PrefetchStats } from '@/lib/video-prefetcher';

export type AccelEngineKind = 'hls-prefetch' | 'range-proxy' | 'hls-direct' | 'native-direct';

export interface PlaybackAccelState {
  engine: AccelEngineKind;
  threads: number;
  workerEnabled: boolean;
  cacheHits: number;
  cacheMisses: number;
  prefetch: PrefetchStats | null;
  bufferedAheadSec: number;
  nextEpisodeReady: boolean;
}

export const DEFAULT_ACCEL_STATE: PlaybackAccelState = {
  engine: 'hls-direct',
  threads: 1,
  workerEnabled: true,
  cacheHits: 0,
  cacheMisses: 0,
  prefetch: null,
  bufferedAheadSec: 0,
  nextEpisodeReady: false,
};

/** 计算当前播放头前方连续可用的已缓冲秒数（供播放器 HUD 实时展示） */
export function measureBufferedAhead(video: HTMLVideoElement | null): number {
  if (!video) return 0;
  try {
    const t = video.currentTime || 0;
    const ranges = video.buffered;
    for (let i = 0; i < ranges.length; i++) {
      const start = ranges.start(i);
      const end = ranges.end(i);
      if (t >= start - 0.5 && t <= end) {
        return Math.max(0, end - t);
      }
    }
  } catch { /* 忽略媒体未就绪读取 */ }
  return 0;
}

function formatBytesMB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function describeEngine(engine: AccelEngineKind, threads: number): {
  short: string;
  full: string;
  accelerated: boolean;
} {
  switch (engine) {
    case 'hls-prefetch':
      return {
        short: `${threads}线程加速`,
        full: `HLS ${threads} 并发分片预取 + 本地缓存命中`,
        accelerated: true,
      };
    case 'range-proxy':
      return {
        short: `${threads}线程Range`,
        full: `服务端 HTTP Range ${threads} 线程并发分块拉取`,
        accelerated: true,
      };
    case 'hls-direct':
      return {
        short: 'Worker加速',
        full: 'HLS.js 独立 Web Worker 后台解复用',
        accelerated: false,
      };
    default:
      return {
        short: '单路直连',
        full: '单连接顺序直连（源端直出）',
        accelerated: false,
      };
  }
}

export function PlaybackAccelBadge({
  state,
  compact = false,
  align = 'right',
  onOpenChange,
  className,
}: {
  state: PlaybackAccelState;
  compact?: boolean;
  align?: 'left' | 'right';
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const updateOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        onOpenChange?.(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [open, onOpenChange]);

  const info = describeEngine(state.engine, state.threads);
  const bufSec = Math.round(state.bufferedAheadSec);
  const totalProbes = state.cacheHits + state.cacheMisses;
  const hitRate = totalProbes > 0 ? Math.round((state.cacheHits / totalProbes) * 100) : 0;

  const hasExplicitPos = /\b(absolute|fixed|sticky)\b/.test(className || '');

  return (
    <div
      ref={rootRef}
      className={cn(!hasExplicitPos && 'relative', 'inline-flex items-center', className)}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => updateOpen(!open)}
        aria-expanded={open}
        title={`${info.full}（点击查看缓冲与加速详情）`}
        className={cn(
          'inline-flex items-center gap-1 rounded-full border backdrop-blur-md transition-colors tabular-nums select-none',
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]',
          info.accelerated
            ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200 hover:bg-emerald-500/30'
            : 'bg-black/55 border-white/15 text-white/80 hover:text-white hover:bg-black/75'
        )}
      >
        <span aria-hidden="true">{info.accelerated ? '⚡' : '▶'}</span>
        <span>{info.short}</span>
        {!compact && state.prefetch && state.prefetch.total > 0 && state.engine === 'hls-prefetch' && (
          <span className="text-white/75">
            {state.prefetch.cached}/{state.prefetch.total}
          </span>
        )}
        {bufSec > 0 && (
          <span className={cn(info.accelerated ? 'text-emerald-300 font-semibold' : 'text-white/70')}>
            +{bufSec}s
          </span>
        )}
      </button>

      {open && (
        <div
          className={cn(
            'absolute top-full mt-1.5 z-[70] rounded-xl border border-white/15 bg-black/90 backdrop-blur-md text-white/90 shadow-2xl',
            compact ? 'w-56 p-2 text-[10px] space-y-1' : 'w-64 p-3 text-[11px] space-y-1.5',
            align === 'right' ? 'right-0' : 'left-0'
          )}
        >
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-white/10">
            <span className="font-semibold text-white">⚡ 播放加速与缓冲状态</span>
            <span
              className={cn(
                'px-1.5 py-0.5 rounded text-[10px] font-medium',
                info.accelerated ? 'bg-emerald-500/25 text-emerald-300' : 'bg-white/10 text-white/70'
              )}
            >
              {info.accelerated ? `${state.threads} 并发开启` : '基础模式'}
            </span>
          </div>

          <div className="flex items-start justify-between gap-2">
            <span className="text-white/55 shrink-0">传输引擎</span>
            <span className="text-right text-emerald-200">{info.full}</span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-white/55">后台线程</span>
            <span>{state.workerEnabled ? 'Web Worker 解码已开启' : '原生媒体管线'}</span>
          </div>

          <div className="flex items-center justify-between gap-2 tabular-nums">
            <span className="text-white/55">前方已缓冲</span>
            <span className="font-medium text-white">
              {bufSec > 0 ? `${bufSec} 秒` : '缓冲中...'}
            </span>
          </div>

          {state.engine === 'hls-prefetch' && state.prefetch && (
            <>
              <div className="flex items-center justify-between gap-2 tabular-nums">
                <span className="text-white/55">分片预取队列</span>
                <span>
                  {state.prefetch.cached}/{state.prefetch.total} 片
                  {state.prefetch.bytes > 0 ? ` (${formatBytesMB(state.prefetch.bytes)})` : ''}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 tabular-nums">
                <span className="text-white/55">本地缓存命中</span>
                <span className={state.cacheHits > 0 ? 'text-emerald-300 font-medium' : ''}>
                  {totalProbes > 0 ? `${state.cacheHits}/${totalProbes} 片 (${hitRate}%)` : '等待分片'}
                </span>
              </div>
            </>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-white/55">下一集预热</span>
            <span className={state.nextEpisodeReady ? 'text-emerald-300' : 'text-white/65'}>
              {state.nextEpisodeReady ? '已提前缓冲就绪' : '待触发 / 随播预热'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
