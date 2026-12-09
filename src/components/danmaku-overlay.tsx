'use client';

import { useEffect, useRef } from 'react';
import type { DanmakuComment } from '@/lib/types';
import type { PlayerSkipApi } from './player-shell';

interface ActiveItem {
  id: number;
  text: string;
  color: string;
  lane: number;
  x: number;
  width: number;
  speed: number;
  mode: 0 | 1;
  bornAt: number;
}

const LANE_COUNT = 8;
const LANE_HEIGHT = 28;
const TOP_PADDING = 14;
const FONT = '600 16px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

/**
 * 轻量高性能 Canvas 弹幕覆盖层（#991）：
 * - 跟随 ArtPlayer 实时时间轴同步渲染、暂停定格、快进/快退自动清屏重同步；
 * - 全程 pointer-events-none，绝不遮挡视频点击暂停与底部控制栏；
 * - 支持用户发送本机即时弹幕（立即亮框滚动展示）。
 */
export function DanmakuOverlay({
  enabled,
  opacity,
  comments,
  localQueue,
  getClock,
}: {
  enabled: boolean;
  opacity: number;
  comments: DanmakuComment[];
  localQueue: DanmakuComment[];
  getClock: () => PlayerSkipApi | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({
    enabled,
    opacity,
    comments,
    getClock,
  });
  stateRef.current = { enabled, opacity, comments, getClock };

  const activeRef = useRef<ActiveItem[]>([]);
  const nextIdRef = useRef(1);
  const lastMediaTimeRef = useRef(0);
  const cursorRef = useRef(0);
  const laneOccupiedUntilRef = useRef<number[]>(new Array(LANE_COUNT).fill(0));
  const consumedLocalCountRef = useRef(0);

  // 剧集/片源切换导致弹幕库重置时同步清空画布状态
  useEffect(() => {
    activeRef.current = [];
    cursorRef.current = 0;
    lastMediaTimeRef.current = 0;
    laneOccupiedUntilRef.current.fill(0);
  }, [comments]);

  // 消费用户刚发送的本地弹幕（直接从右侧飘出并带金色高亮边框）
  useEffect(() => {
    if (localQueue.length <= consumedLocalCountRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const widthPx = canvas?.width ? canvas.width / (window.devicePixelRatio || 1) : 800;

    for (let i = consumedLocalCountRef.current; i < localQueue.length; i++) {
      const dm = localQueue[i];
      if (!dm) continue;
      if (ctx) ctx.font = FONT;
      const w = ctx ? ctx.measureText(dm.text).width : dm.text.length * 16;
      activeRef.current.push({
        id: nextIdRef.current++,
        text: dm.text,
        color: '#fbbf24',
        lane: i % LANE_COUNT,
        x: widthPx + 12,
        width: w + 16,
        speed: 145,
        mode: 0,
        bornAt: performance.now(),
      });
    }
    consumedLocalCountRef.current = localQueue.length;
  }, [localQueue]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastFrameMs = performance.now();

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      if (w > 0 && h > 0) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const { enabled: isOn, opacity: alpha, comments: list, getClock: clockFn } = stateRef.current;
      const cssW = canvas.width / Math.min(2, window.devicePixelRatio || 1);
      const cssH = canvas.height / Math.min(2, window.devicePixelRatio || 1);

      ctx.clearRect(0, 0, cssW, cssH);

      if (!isOn || cssW <= 0 || cssH <= 0) {
        activeRef.current = [];
        rafId = requestAnimationFrame(tick);
        return;
      }

      const clock = clockFn();
      const mediaTime = clock?.getCurrentTime() ?? 0;
      const paused = clock ? clock.isPaused() : true;

      // 检测拖动进度条（向前跳超过 2.5s 或向后跳超过 1s）：重定位游标并清掉过期弹幕
      if (mediaTime < lastMediaTimeRef.current - 1 || mediaTime > lastMediaTimeRef.current + 2.5) {
        activeRef.current = [];
        laneOccupiedUntilRef.current.fill(0);
        let idx = 0;
        while (idx < list.length && list[idx].time < mediaTime) idx++;
        cursorRef.current = idx;
      }
      lastMediaTimeRef.current = mediaTime;

      // 发射到达当前秒数的新弹幕
      if (!paused && list.length > 0) {
        ctx.font = FONT;
        let launched = 0;
        while (cursorRef.current < list.length && list[cursorRef.current].time <= mediaTime) {
          const dm = list[cursorRef.current++];
          if (mediaTime - dm.time > 1.5 || launched >= 6) continue;
          const textW = ctx.measureText(dm.text).width;

          let bestLane = 0;
          let earliest = Infinity;
          for (let l = 0; l < LANE_COUNT; l++) {
            if (laneOccupiedUntilRef.current[l] <= nowMs) {
              bestLane = l;
              break;
            }
            if (laneOccupiedUntilRef.current[l] < earliest) {
              earliest = laneOccupiedUntilRef.current[l];
              bestLane = l;
            }
          }
          // 若所有泳道全满，丢弃部分过密弹幕保证观影画面清爽
          if (laneOccupiedUntilRef.current[bestLane] > nowMs + 1200) continue;

          const speed = 115 + Math.min(90, dm.text.length * 4);
          const travelToClearMs = ((textW + 40) / speed) * 1000;
          laneOccupiedUntilRef.current[bestLane] = nowMs + travelToClearMs;

          activeRef.current.push({
            id: nextIdRef.current++,
            text: dm.text,
            color: dm.color,
            lane: bestLane,
            x: cssW + 10,
            width: textW,
            speed,
            mode: dm.mode,
            bornAt: nowMs,
          });
          launched++;
        }
      }

      // 绘制并推进存活弹幕
      ctx.save();
      ctx.globalAlpha = Math.min(1, Math.max(0.2, alpha));
      ctx.font = FONT;
      ctx.textBaseline = 'top';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.78)';

      const alive: ActiveItem[] = [];
      for (const item of activeRef.current) {
        if (item.mode === 1) {
          if (nowMs - item.bornAt > 3800) continue;
          const x = Math.max(12, (cssW - item.width) / 2);
          const y = TOP_PADDING + (item.lane % 4) * LANE_HEIGHT;
          ctx.strokeText(item.text, x, y);
          ctx.fillStyle = item.color;
          ctx.fillText(item.text, x, y);
          alive.push(item);
        } else {
          if (!paused) item.x -= item.speed * dt;
          if (item.x + item.width < -20) continue;
          const y = TOP_PADDING + item.lane * LANE_HEIGHT;
          if (y + LANE_HEIGHT < cssH - 48) {
            ctx.strokeText(item.text, item.x, y);
            ctx.fillStyle = item.color;
            ctx.fillText(item.text, item.x, y);
          }
          alive.push(item);
        }
      }
      activeRef.current = alive;
      ctx.restore();

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 bottom-12 z-[15] w-full h-[calc(100%-3rem)]"
    />
  );
}
