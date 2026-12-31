'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export type SpectrumTheme = 'gold' | 'rainbow' | 'classic';

const SPECTRUM_CHANNEL = 'lumina-music-spectrum-v1';
const THEME_STORAGE_KEY = 'lumina-spectrum-theme-v1';
const BIN_COUNT = 36;

export const SPECTRUM_THEME_LABELS: Record<SpectrumTheme, string> = {
  gold: '光影暖金',
  rainbow: '彩虹霓虹',
  classic: '经典音响',
};

const THEME_ORDER: SpectrumTheme[] = ['gold', 'rainbow', 'classic'];

function readSavedTheme(): SpectrumTheme {
  if (typeof window === 'undefined') return 'gold';
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'gold' || raw === 'rainbow' || raw === 'classic') return raw;
  } catch {
    /* ignore */
  }
  return 'gold';
}

function saveTheme(theme: SpectrumTheme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* ignore */
  }
}

/** 进程内最新频谱帧（供同窗口 60fps 零序列化读取，跨窗口走 BroadcastChannel 同步） */
const liveBins = new Float32Array(BIN_COUNT);
let liveUpdatedAt = 0;
let livePlaying = false;

/** 按 <audio> 实例缓存已绑定的 Web Audio AnalyserNode，避免重复 createMediaElementSource 报错 */
const analyserByAudio = new WeakMap<
  HTMLAudioElement,
  { ctx: AudioContext; analyser: AnalyserNode; freqBuf: Uint8Array<ArrayBuffer> }
>();

function ensureAnalyser(audio: HTMLAudioElement) {
  const existing = analyserByAudio.get(audio);
  if (existing) {
    if (existing.ctx.state === 'suspended') {
      void existing.ctx.resume().catch(() => {});
    }
    return existing;
  }
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -18;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    const entry = { ctx, analyser, freqBuf };
    analyserByAudio.set(audio, entry);
    return entry;
  } catch {
    return null;
  }
}

/**
 * 挂在当前负责出声的 GlobalMusicBar 上：
 * 从真实 <audio> 提取 FFT 频谱能量写入进程共享缓冲，并按 ~25fps 节流广播给主窗口音乐大厅。
 */
export function useAudioSpectrumPublisher(
  audioRef: React.RefObject<HTMLAudioElement | null>,
  playing: boolean
): void {
  useEffect(() => {
    livePlaying = playing;
    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        ch = new BroadcastChannel(SPECTRUM_CHANNEL);
      } catch {
        ch = null;
      }
    }

    if (!playing) {
      liveBins.fill(0);
      liveUpdatedAt = Date.now();
      ch?.postMessage({ type: 'spectrum', playing: false, bins: [] });
      return () => {
        ch?.close();
      };
    }

    let rafId = 0;
    let lastBroadcast = 0;
    let silentFrames = 0;

    const sample = (now: number) => {
      const audio = audioRef.current;
      let hasRealEnergy = false;

      if (audio && !audio.paused && !audio.ended) {
        const node = ensureAnalyser(audio);
        if (node) {
          node.analyser.getByteFrequencyData(node.freqBuf);
          const srcLen = node.freqBuf.length; // 128 bins
          let maxVal = 0;
          // 对数加权映射：低/中频占主要视觉宽度，高频不塌陷
          for (let i = 0; i < BIN_COUNT; i++) {
            const t0 = i / BIN_COUNT;
            const t1 = (i + 1) / BIN_COUNT;
            const lo = Math.min(srcLen - 1, Math.floor(Math.pow(t0, 1.38) * (srcLen * 0.78)));
            const hi = Math.max(lo + 1, Math.min(srcLen, Math.ceil(Math.pow(t1, 1.38) * (srcLen * 0.78))));
            let peak = 0;
            for (let k = lo; k < hi; k++) {
              if (node.freqBuf[k] > peak) peak = node.freqBuf[k];
            }
            const norm = Math.min(1, (peak / 255) * 1.15);
            if (norm > maxVal) maxVal = norm;
            liveBins[i] = liveBins[i] * 0.28 + norm * 0.72;
          }
          if (maxVal > 0.015) {
            hasRealEnergy = true;
            silentFrames = 0;
          }
        }
      }

      // 少数外链电台因跨域未返回 CORS 头导致 Analyser 全 0 时，优雅回退为柔和律动（绝不静音）
      if (!hasRealEnergy) {
        silentFrames += 1;
        if (silentFrames > 14 && audio && !audio.paused && !audio.ended) {
          const sec = now * 0.0042;
          for (let i = 0; i < BIN_COUNT; i++) {
            const centerBias = 1 - Math.abs(i / (BIN_COUNT - 1) - 0.36) * 0.75;
            const wave =
              0.38 +
              0.26 * Math.sin(sec * 1.7 + i * 0.52) +
              0.2 * Math.sin(sec * 2.9 - i * 0.31) +
              0.14 * Math.cos(sec * 4.3 + i * 0.88);
            const target = Math.max(0.08, Math.min(0.92, wave * centerBias));
            liveBins[i] = liveBins[i] * 0.6 + target * 0.4;
          }
        }
      }

      liveUpdatedAt = Date.now();

      if (ch && now - lastBroadcast >= 40) {
        lastBroadcast = now;
        const compact = new Array<number>(BIN_COUNT);
        for (let i = 0; i < BIN_COUNT; i++) {
          compact[i] = Math.round(liveBins[i] * 100) / 100;
        }
        try {
          ch.postMessage({ type: 'spectrum', playing: true, bins: compact });
        } catch {
          /* ignore */
        }
      }

      rafId = window.requestAnimationFrame(sample);
    };

    rafId = window.requestAnimationFrame(sample);
    return () => {
      window.cancelAnimationFrame(rafId);
      ch?.close();
    };
  }, [audioRef, playing]);
}

function segmentColor(theme: SpectrumTheme, barIndex: number, barCount: number, rowRatio: number): string {
  if (theme === 'classic') {
    // 经典音响绿 -> 黄 -> 橙 -> 红（图 2 风格）
    if (rowRatio < 0.5) return '#22c55e';
    if (rowRatio < 0.74) return '#eab308';
    if (rowRatio < 0.88) return '#f97316';
    return '#ef4444';
  }
  if (theme === 'rainbow') {
    // 彩虹霓虹分段频谱（图 3 风格：青 -> 蓝紫 -> 粉红 -> 橙黄 -> 翠绿 -> 青）
    const hue = Math.round((195 + (barIndex / Math.max(1, barCount - 1)) * 280) % 360);
    const light = 54 + Math.round(rowRatio * 14);
    return `hsl(${hue}, 88%, ${light}%)`;
  }
  // 光影暖金（默认）：琥珀深金 -> 暖橙金 -> 亮金 -> 高光浅金
  if (rowRatio < 0.4) return '#d97706';
  if (rowRatio < 0.72) return '#f59e0b';
  if (rowRatio < 0.9) return '#fbbf24';
  return '#fde68a';
}

function peakColor(theme: SpectrumTheme, barIndex: number, barCount: number): string {
  if (theme === 'classic') return '#fef08a';
  if (theme === 'rainbow') {
    const hue = Math.round((195 + (barIndex / Math.max(1, barCount - 1)) * 280) % 360);
    return `hsl(${hue}, 95%, 78%)`;
  }
  return '#fef3c7';
}

export interface MusicSpectrumProps {
  playing: boolean;
  /** ambient: 播放器底部氛围背景；wide: 音乐大厅当前播放行宽屏频谱舞台 */
  variant: 'ambient' | 'wide';
  bars?: number;
  className?: string;
  allowThemeToggle?: boolean;
}

export function MusicSpectrum({
  playing,
  variant,
  bars,
  className,
  allowThemeToggle = false,
}: MusicSpectrumProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [theme, setTheme] = useState<SpectrumTheme>(() => readSavedTheme());
  const themeRef = useRef<SpectrumTheme>(theme);
  themeRef.current = theme;

  const barCount = bars ?? (variant === 'wide' ? 36 : 32);

  // 跨窗口同步灯效主题选择
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(SPECTRUM_CHANNEL);
    const onMsg = (e: MessageEvent) => {
      const msg = e.data as { type?: string; theme?: SpectrumTheme; playing?: boolean; bins?: number[] };
      if (msg?.type === 'theme' && msg.theme && THEME_ORDER.includes(msg.theme)) {
        setTheme(msg.theme);
      } else if (msg?.type === 'spectrum') {
        livePlaying = Boolean(msg.playing);
        if (Array.isArray(msg.bins) && msg.bins.length > 0) {
          const n = Math.min(BIN_COUNT, msg.bins.length);
          for (let i = 0; i < n; i++) {
            liveBins[i] = msg.bins[i];
          }
          liveUpdatedAt = Date.now();
        } else if (!msg.playing) {
          liveBins.fill(0);
          liveUpdatedAt = Date.now();
        }
      }
    };
    ch.addEventListener('message', onMsg);
    return () => {
      ch.removeEventListener('message', onMsg);
      ch.close();
    };
  }, []);

  const cycleTheme = useCallback(
    (e: React.MouseEvent) => {
      if (!allowThemeToggle) return;
      e.stopPropagation();
      const idx = THEME_ORDER.indexOf(themeRef.current);
      const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
      setTheme(next);
      saveTheme(next);
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          const ch = new BroadcastChannel(SPECTRUM_CHANNEL);
          ch.postMessage({ type: 'theme', theme: next });
          ch.close();
        } catch {
          /* ignore */
        }
      }
    },
    [allowThemeToggle]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const displayed = new Float32Array(barCount);
    const peaks = new Float32Array(barCount);
    const peakHold = new Float32Array(barCount);
    let rafId = 0;
    let active = true;

    const render = (now: number) => {
      if (!active) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(1, Math.floor(rect.width));
      const cssH = Math.max(1, Math.floor(rect.height));
      if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
        canvas.width = cssW * dpr;
        canvas.height = cssH * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const isFresh = Date.now() - liveUpdatedAt < 800;
      const shouldPulse = playing && (livePlaying || isFresh);
      let anyVisible = false;

      const gapX = variant === 'wide' ? 3 : 2;
      const segH = variant === 'wide' ? 3 : 2.5;
      const gapY = variant === 'wide' ? 1.5 : 1.5;
      const stepY = segH + gapY;
      const maxSegs = Math.max(3, Math.floor(cssH / stepY));
      const colW = Math.max(2, (cssW - gapX * (barCount - 1)) / barCount);
      const curTheme = themeRef.current;

      for (let i = 0; i < barCount; i++) {
        let target = 0;
        if (playing) {
          if (isFresh) {
            const srcIdx = Math.min(BIN_COUNT - 1, Math.floor((i / barCount) * BIN_COUNT));
            target = liveBins[srcIdx];
          } else {
            // 尚未收到广播帧前的短暂平滑过渡
            const sec = now * 0.004;
            target = 0.22 + 0.16 * Math.sin(sec * 2.1 + i * 0.45) + 0.12 * Math.cos(sec * 3.3 - i * 0.27);
          }
        }

        if (target > displayed[i]) {
          displayed[i] = displayed[i] * 0.35 + target * 0.65;
        } else {
          displayed[i] = Math.max(0, displayed[i] - (playing ? 0.032 : 0.06));
        }

        if (displayed[i] >= peaks[i]) {
          peaks[i] = displayed[i];
          peakHold[i] = 10;
        } else if (peakHold[i] > 0) {
          peakHold[i] -= 1;
        } else {
          peaks[i] = Math.max(0, peaks[i] - 0.018);
        }

        if (displayed[i] > 0.008 || peaks[i] > 0.008) anyVisible = true;

        const x = i * (colW + gapX);
        const litSegs = Math.round(displayed[i] * maxSegs);

        for (let s = 0; s < litSegs; s++) {
          const ratio = (s + 1) / maxSegs;
          const y = cssH - (s + 1) * stepY + gapY;
          ctx.fillStyle = segmentColor(curTheme, i, barCount, ratio);
          ctx.fillRect(x, y, colW, segH);
        }

        // 顶部缓落峰值小点（经典 LED 电平表质感）
        if (variant === 'wide' && peaks[i] > 0.05) {
          const peakSeg = Math.min(maxSegs - 1, Math.floor(peaks[i] * maxSegs));
          const py = cssH - (peakSeg + 1) * stepY + gapY;
          ctx.fillStyle = peakColor(curTheme, i, barCount);
          ctx.fillRect(x, py, colW, segH);
        }
      }

      // 暂停且回落归零或页面隐藏时停帧，0 CPU 占用
      if ((shouldPulse || playing || anyVisible) && !document.hidden) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    const onVis = () => {
      if (!document.hidden && playing) {
        window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(render);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    rafId = window.requestAnimationFrame(render);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
      window.cancelAnimationFrame(rafId);
    };
  }, [playing, barCount, variant]);

  if (variant === 'ambient') {
    return (
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={cn(
          'pointer-events-none select-none w-full h-full block',
          className
        )}
      />
    );
  }

  return (
    <div
      onClick={cycleTheme}
      title={allowThemeToggle ? `实时音频频谱（当前：${SPECTRUM_THEME_LABELS[theme]}，点击切换灯效）` : undefined}
      className={cn(
        'relative select-none overflow-hidden rounded-lg',
        allowThemeToggle && 'cursor-pointer hover:opacity-95 transition-opacity',
        className
      )}
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
}
