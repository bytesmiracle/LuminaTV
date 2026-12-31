'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export type SpectrumStyle = 'wave-gold' | 'bars-gold' | 'bars-rainbow' | 'bars-classic' | 'off';

const SPECTRUM_CHANNEL = 'lumina-music-spectrum-v1';
const STYLE_STORAGE_KEY = 'lumina-spectrum-style-v2';
const BIN_COUNT = 44;

export const SPECTRUM_STYLE_LABELS: Record<SpectrumStyle, string> = {
  'wave-gold': '暖金波浪',
  'bars-gold': '暖金音柱',
  'bars-rainbow': '彩虹音柱',
  'bars-classic': '经典音响',
  off: '已关闭',
};

const STYLE_ORDER: SpectrumStyle[] = ['wave-gold', 'bars-gold', 'bars-rainbow', 'bars-classic', 'off'];

function readSavedStyle(): SpectrumStyle {
  if (typeof window === 'undefined') return 'wave-gold';
  try {
    const raw = localStorage.getItem(STYLE_STORAGE_KEY);
    if (raw && (STYLE_ORDER as string[]).includes(raw)) return raw as SpectrumStyle;
  } catch {
    /* ignore */
  }
  return 'wave-gold';
}

function saveStyle(style: SpectrumStyle): void {
  try {
    localStorage.setItem(STYLE_STORAGE_KEY, style);
  } catch {
    /* ignore */
  }
}

/** 同窗口共享订阅，保证同一窗口内按钮与画布瞬间同步 */
const localStyleListeners = new Set<(style: SpectrumStyle) => void>();

export function useSpectrumStyle(): {
  style: SpectrumStyle;
  label: string;
  cycleStyle: () => void;
} {
  const [style, setStyle] = useState<SpectrumStyle>(() => readSavedStyle());

  useEffect(() => {
    const onLocal = (next: SpectrumStyle) => setStyle(next);
    localStyleListeners.add(onLocal);

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        ch = new BroadcastChannel(SPECTRUM_CHANNEL);
        ch.onmessage = (e: MessageEvent) => {
          const msg = e.data as { type?: string; style?: SpectrumStyle };
          if (msg?.type === 'style' && msg.style && STYLE_ORDER.includes(msg.style)) {
            setStyle(msg.style);
          }
        };
      } catch {
        ch = null;
      }
    }
    return () => {
      localStyleListeners.delete(onLocal);
      ch?.close();
    };
  }, []);

  const cycleStyle = useCallback(() => {
    const cur = readSavedStyle();
    const next = STYLE_ORDER[(STYLE_ORDER.indexOf(cur) + 1) % STYLE_ORDER.length];
    saveStyle(next);
    for (const fn of localStyleListeners) fn(next);
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(SPECTRUM_CHANNEL);
        ch.postMessage({ type: 'style', style: next });
        ch.close();
      } catch {
        /* ignore */
      }
    }
  }, []);

  return { style, label: SPECTRUM_STYLE_LABELS[style], cycleStyle };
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
    analyser.smoothingTimeConstant = 0.8;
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
          const srcLen = node.freqBuf.length; // 128 bins (~0..22kHz)
          // 只取人耳最活跃的音乐频段（bins 1..54，约 170Hz..9.3kHz），跳过直流和几乎无能量的超高频
          const usableEnd = Math.min(srcLen, 54);
          let maxVal = 0;
          // 粉红噪声/真实音乐天然低频能量大、高频能量小；
          // 1) 做高频增益倾斜补偿（左低频略压 0.78x，右高频渐增至 1.85x）
          // 2) 用对称折叠+错位交错映射，让左、中、右全宽都有真实起伏的峰谷，不会左高右低
          for (let i = 0; i < BIN_COUNT; i++) {
            // 将全宽映射到活跃频段：从中间向两侧展开并微错位，避免机械镜像
            const distFromCenter = Math.abs((i + 0.5) / BIN_COUNT - 0.5) * 2; // 0(中) -> 1(两侧)
            const sideJitter = (i % 2 === 0 ? 0.04 : -0.03) * (1 - distFromCenter * 0.5);
            const u = Math.max(0, Math.min(0.999, distFromCenter + sideJitter));
            const idx = 1 + Math.floor(Math.pow(u, 1.25) * (usableEnd - 2));
            const idx2 = Math.min(usableEnd - 1, idx + 1);
            const raw = Math.max(node.freqBuf[idx], node.freqBuf[idx2] * 0.92) / 255;
            // 高频倾斜补偿 + 动态对比度拉伸（谷更低、峰更明显）
            const tilt = 0.78 + u * 1.15;
            const boosted = Math.min(1, raw * tilt);
            const shaped = Math.pow(boosted, 1.32);
            if (shaped > maxVal) maxVal = shaped;
            liveBins[i] = liveBins[i] * 0.3 + shaped * 0.7;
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
            const centerBias = 1 - Math.abs(i / (BIN_COUNT - 1) - 0.38) * 0.65;
            const wave =
              0.38 +
              0.26 * Math.sin(sec * 1.7 + i * 0.48) +
              0.2 * Math.sin(sec * 2.9 - i * 0.28) +
              0.14 * Math.cos(sec * 4.3 + i * 0.82);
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

function segmentColor(style: SpectrumStyle, barIndex: number, barCount: number, rowRatio: number): string {
  if (style === 'bars-classic') {
    if (rowRatio < 0.5) return '#22c55e';
    if (rowRatio < 0.74) return '#eab308';
    if (rowRatio < 0.88) return '#f97316';
    return '#ef4444';
  }
  if (style === 'bars-rainbow') {
    const hue = Math.round((195 + (barIndex / Math.max(1, barCount - 1)) * 280) % 360);
    const light = 54 + Math.round(rowRatio * 14);
    return `hsl(${hue}, 88%, ${light}%)`;
  }
  if (rowRatio < 0.4) return '#d97706';
  if (rowRatio < 0.72) return '#f59e0b';
  if (rowRatio < 0.9) return '#fbbf24';
  return '#fde68a';
}

/** 绘制双层丝滑波浪曲线（主波峰 + 次级谐波柔和填充），左右 100% 贯穿 */
function drawSmoothWave(
  ctx: CanvasRenderingContext2D,
  values: Float32Array,
  cssW: number,
  cssH: number,
  now: number
): void {
  const n = values.length;
  if (n < 2) return;

  const drawLayer = (
    scale: number,
    phaseShift: number,
    strokeColor: string,
    lineWidth: number,
    fillTop: string,
    fillBottom: string
  ) => {
    const pts: Array<{ x: number; y: number }> = [];
    const stepX = cssW / (n - 1);
    const sec = now * 0.0024;
    for (let i = 0; i < n; i++) {
      const ripple = 0.06 * Math.sin(sec * 2.2 + i * 0.42 + phaseShift);
      const amp = Math.max(0.02, Math.min(1, values[i] * scale + ripple));
      const x = i * stepX;
      const y = cssH - amp * (cssH * 0.86) - 1;
      pts.push({ x, y });
    }

    // 填充渐变区域
    ctx.beginPath();
    ctx.moveTo(0, cssH);
    ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 0; i < n - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    ctx.lineTo(pts[n - 1].x, pts[n - 1].y);
    ctx.lineTo(cssW, cssH);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, 0, 0, cssH);
    grad.addColorStop(0, fillTop);
    grad.addColorStop(1, fillBottom);
    ctx.fillStyle = grad;
    ctx.fill();

    // 描边流光曲线
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < n - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) * 0.5;
      const my = (pts[i].y + pts[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    ctx.lineTo(pts[n - 1].x, pts[n - 1].y);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  };

  // 后景柔和次波
  drawLayer(
    0.72,
    1.8,
    'rgba(245, 158, 11, 0.35)',
    1.2,
    'rgba(217, 119, 6, 0.24)',
    'rgba(217, 119, 6, 0.02)'
  );
  // 前景高亮暖金主波
  drawLayer(
    0.96,
    0,
    'rgba(253, 224, 71, 0.82)',
    1.6,
    'rgba(251, 191, 36, 0.42)',
    'rgba(245, 158, 11, 0.04)'
  );
}

export interface MusicSpectrumProps {
  playing: boolean;
  bars?: number;
  className?: string;
}

export function MusicSpectrum({ playing, bars = 44, className }: MusicSpectrumProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { style } = useSpectrumStyle();
  const styleRef = useRef<SpectrumStyle>(style);
  styleRef.current = style;

  // 接收跨窗口实时频谱帧
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(SPECTRUM_CHANNEL);
    const onMsg = (e: MessageEvent) => {
      const msg = e.data as { type?: string; playing?: boolean; bins?: number[] };
      if (msg?.type === 'spectrum') {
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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (style === 'off') {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const displayed = new Float32Array(bars);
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

      const curStyle = styleRef.current;
      if (curStyle === 'off') return;

      const isFresh = Date.now() - liveUpdatedAt < 800;
      const shouldPulse = playing && (livePlaying || isFresh);
      let anyVisible = false;

      for (let i = 0; i < bars; i++) {
        let target = 0;
        if (playing) {
          if (isFresh) {
            const srcIdx = Math.min(BIN_COUNT - 1, Math.floor((i / bars) * BIN_COUNT));
            target = liveBins[srcIdx];
          } else {
            const sec = now * 0.004;
            target = 0.22 + 0.16 * Math.sin(sec * 2.1 + i * 0.45) + 0.12 * Math.cos(sec * 3.3 - i * 0.27);
          }
        }
        if (target > displayed[i]) {
          displayed[i] = displayed[i] * 0.35 + target * 0.65;
        } else {
          displayed[i] = Math.max(0, displayed[i] - (playing ? 0.032 : 0.06));
        }
        if (displayed[i] > 0.008) anyVisible = true;
      }

      if (curStyle === 'wave-gold') {
        if (anyVisible) {
          drawSmoothWave(ctx, displayed, cssW, cssH, now);
        }
      } else {
        const gapX = 2;
        const segH = 2.5;
        const gapY = 1.5;
        const stepY = segH + gapY;
        const maxSegs = Math.max(3, Math.floor(cssH / stepY));
        const colW = Math.max(2, (cssW - gapX * (bars - 1)) / bars);

        for (let i = 0; i < bars; i++) {
          const x = i * (colW + gapX);
          const litSegs = Math.round(displayed[i] * maxSegs);
          for (let s = 0; s < litSegs; s++) {
            const ratio = (s + 1) / maxSegs;
            const y = cssH - (s + 1) * stepY + gapY;
            ctx.fillStyle = segmentColor(curStyle, i, bars, ratio);
            ctx.fillRect(x, y, colW, segH);
          }
        }
      }

      if ((shouldPulse || playing || anyVisible) && !document.hidden) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    const onVis = () => {
      if (!document.hidden && playing && styleRef.current !== 'off') {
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
  }, [playing, bars, style]);

  if (style === 'off') return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn('pointer-events-none select-none w-full h-full block', className)}
    />
  );
}
