'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { livePlaylistsQuery } from '@/lib/live-playlists';
import {
  canIdlePreCacheNow,
  enforceSmartCacheQuota,
  prewarmMusicChart,
  prewarmMusicMv,
  prewarmPortalLatestFeeds,
  prewarmShortsCategory,
  prewarmVodSourceHealth,
  prewarmWatchingHistory,
} from '@/lib/smart-cache';
import { isLocalPlaybackHost } from '@/lib/hls-loader';
import { useMusicStore } from '@/lib/music-store';
import { allLiveSources, LIVE_PROBE_TTL_MS, useAppStore } from '@/lib/store';
import { enforceQuota } from '@/lib/video-cache';
import { useAuth } from './auth';

const IDLE_THRESHOLD_MS = 15_000;
const STEP_INTERVAL_MS = 5000;
const TRAY_STEP_INTERVAL_MS = 4500;
const TRAY_BUSY_BACKOFF_MS = 15_000;
const FOREGROUND_BUSY_BACKOFF_MS = 10_000;
const TRAY_ROUND_INTERVAL_MS = 180_000;
const FOREGROUND_ROUND_INTERVAL_MS = 10 * 60_000;
/** 后台测活每轮 / 累计的频道数：直播页自己会测可见频道，这里只覆盖首屏 */
const LIVE_PROBE_BATCH = 10;
const LIVE_PROBE_TOTAL = 60;
const PREFETCH_STALE_MS = 8 * 60 * 1000;
const PLATFORMS = ['腾讯视频', '爱奇艺', '优酷', '芒果TV', '哔哩哔哩', 'Netflix'] as const;
const SHORTS_PREWARM_CATEGORIES = ['all', 'liveaction', 'urban', 'ancient', 'anime2d3d'] as const;
const MUSIC_PREWARM_CHARTS = ['hot', 'douyin', 'new', 'bilibili'] as const;

interface SystemIdleStatus {
  cpuUsagePct: number;
  memUsedPct: number;
  cpuIdle: boolean;
  cpuBusy: boolean;
  sampled: boolean;
}

function hasActiveMediaPlaying(): boolean {
  if (typeof document === 'undefined') return false;
  const media = document.querySelectorAll('video, audio');
  for (const el of media) {
    const m = el as HTMLMediaElement;
    if (!m.paused && !m.ended && m.readyState >= 2) return true;
  }
  return false;
}

type IdleDeadlineLike = { timeRemaining?: () => number };
type RequestIdleFn = (cb: (deadline: IdleDeadlineLike) => void, opts?: { timeout?: number }) => number;

function scheduleIdle(fn: () => void): () => void {
  const ric = (window as unknown as { requestIdleCallback?: RequestIdleFn }).requestIdleCallback;
  const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
  if (typeof ric === 'function') {
    const id = ric(() => fn(), { timeout: 2500 });
    return () => cic?.(id);
  }
  const id = window.setTimeout(fn, 200);
  return () => window.clearTimeout(id);
}

/**
 * 全局空闲预加载器：
 * 当用户停止交互超过 15 秒且当前不在视频播放页（/watch）时，利用浏览器空闲时间
 * 温和预热各子菜单路由（直播 / 点播发现 / 关于）、首页各分类片单、六大平台热播及直播频道列表，
 * 让切换子菜单接近本地应用的秒开体验；用户一旦恢复操作立即让出。
 */
export function IdlePrefetcher() {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { checked, canView } = useAuth();
  const lastActivityRef = useRef<number>(Date.now());
  const cursorRef = useRef<number>(0);
  const routesPrefetchedRef = useRef<boolean>(false);

  // 记录用户最近一次交互时间（被动监听，零滚动开销）
  useEffect(() => {
    // TV 大屏设备 CPU/内存资源紧张，不做后台大规模预热请求，避免拖慢遥控器响应
    if (typeof document !== 'undefined' && document.documentElement.dataset.tv === '1') return;
    const bump = () => {
      lastActivityRef.current = Date.now();
    };
    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
    for (const ev of events) {
      window.addEventListener(ev, bump, { passive: true });
    }
    return () => {
      for (const ev of events) {
        window.removeEventListener(ev, bump);
      }
    };
  }, []);

  useEffect(() => {
    // 播放页与 TV 大屏模式优先保证前台流畅度，不做后台大规模预热；未鉴权时不发无效请求
    if (!checked || !canView || pathname.startsWith('/watch')) return;
    if (typeof document !== 'undefined' && document.documentElement.dataset.tv === '1') return;

    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const abortCtrl = new AbortController();

    const buildTasks = (): Array<() => Promise<void>> => {
      const tasks: Array<() => Promise<void>> = [];

      // 1. 预取子菜单页面路由 chunk（一次性，含短剧与音乐大厅）
      if (!routesPrefetchedRef.current) {
        tasks.push(async () => {
          routesPrefetchedRef.current = true;
          router.prefetch('/shorts');
          router.prefetch('/live');
          router.prefetch('/music');
          router.prefetch('/?tab=discover');
          router.prefetch('/about');
        });
      }

      // 2. 优先预热「在追的剧」（观看历史最近 3 部：详情 + 续播/下一集片头分片）
      tasks.push(async () => {
        await prewarmWatchingHistory({ signal: abortCtrl.signal, limit: 3 });
      });

      // 3. 提前预缓存短剧大厅核心分类目录 + 头部高概率点击剧集首段与自动预测速
      for (const cat of SHORTS_PREWARM_CATEGORIES) {
        tasks.push(async () => {
          await prewarmShortsCategory(cat, { signal: abortCtrl.signal });
        });
      }

      // 3b. 提前预加载音乐大厅热门榜单与高清 MV 首屏
      for (const chartType of MUSIC_PREWARM_CHARTS) {
        tasks.push(async () => {
          const hasLx = Boolean(useMusicStore.getState().activeLxScriptId);
          await prewarmMusicChart(chartType, { signal: abortCtrl.signal, hasLx });
        });
      }
      tasks.push(async () => {
        await prewarmMusicMv({ signal: abortCtrl.signal });
      });

      // 3c. 点播采集站空闲健康度与响应延迟预测速（每轮 4 站，让最快播与切换源直接使用测速排序）
      tasks.push(async () => {
        await prewarmVodSourceHealth({ signal: abortCtrl.signal, batchSize: 4 });
      });

      // 4. 首页各频道豆瓣片单（与 portal-home.tsx 共用完全一致的 queryKey）
      const doubanJobs: Array<{ key: unknown[]; category: string; sort?: 'U' | 'S'; range?: string }> = [
        { key: ['portal-movies'], category: '电影' },
        { key: ['portal-tv'], category: '电视剧' },
        { key: ['portal-anime'], category: '动漫' },
        { key: ['portal-variety'], category: '综艺' },
        { key: ['portal-sports'], category: '体育' },
        { key: ['portal-top-rated'], category: '电影', sort: 'S', range: '8,10' },
      ];
      for (const job of doubanJobs) {
        tasks.push(async () => {
          await queryClient.prefetchQuery({
            queryKey: job.key,
            queryFn: () =>
              api.doubanDiscover({
                category: job.category,
                sort: job.sort ?? 'U',
                range: job.range ?? '0,10',
                start: 0,
              }),
            staleTime: PREFETCH_STALE_MS,
          });
        });
      }

      // 5. 六大平台热播（腾讯 / 爱奇艺 / 优酷 / 芒果TV / B站 / Netflix）
      for (const platform of PLATFORMS) {
        tasks.push(async () => {
          await queryClient.prefetchQuery({
            queryKey: ['portal-platform-hot', platform, 'tv'],
            queryFn: () => api.platformHot({ platform, kind: 'tv', count: 24 }),
            staleTime: PREFETCH_STALE_MS,
          });
        });
      }

      // 5b. 首页「最新入库」与「影视解说」后台静默保鲜（写入 IndexedDB 供下次秒开）
      tasks.push(async () => {
        await prewarmPortalLatestFeeds({ signal: abortCtrl.signal });
      });

      // 6. 电视直播大厅频道列表预热 + 闲置自动预先测活前 60 个未测频道（进入直播页直接看见绿点）
      tasks.push(async () => {
        const state = useAppStore.getState();
        const enabledLive = allLiveSources(state).filter((s) => state.liveSelectedUrls.includes(s.url));
        if (enabledLive.length === 0) return;
        const playlists = await queryClient.fetchQuery({
          ...livePlaylistsQuery(queryClient, enabledLive, (url, signal) => api.livePlaylist(url, false, signal)),
          staleTime: PREFETCH_STALE_MS,
        });
        const now = Date.now();
        const cachedProbe = useAppStore.getState().liveProbeResults;
        // 优先排列中文/央视/卫视/体育频道，分批探活，打开直播首屏即有绿点
        const unprobedRows: Array<{ url: string; prio: number }> = [];
        const seenLiveUrl = new Set<string>();
        let freshCount = 0;
        for (const row of playlists) {
          if (row.result.status !== 'fulfilled') continue;
          for (const ch of row.result.value.channels) {
            if (!ch?.url || seenLiveUrl.has(ch.url)) continue;
            seenLiveUrl.add(ch.url);
            const entry = cachedProbe[ch.url];
            if (entry && now - entry.timestamp < LIVE_PROBE_TTL_MS) {
              freshCount += 1;
              continue;
            }
            const g = `${ch.group || ''} ${ch.name || ''}`;
            const prio = /央视|cctv|卫视|体育|电影|华语/i.test(g) ? 0 : 1;
            unprobedRows.push({ url: ch.url, prio });
          }
        }
        unprobedRows.sort((a, b) => a.prio - b.prio);
        const remainingBudget = Math.max(0, LIVE_PROBE_TOTAL - freshCount);
        const unprobed = unprobedRows.slice(0, Math.min(LIVE_PROBE_BATCH, remainingBudget)).map((r) => r.url);
        if (unprobed.length > 0 && !abortCtrl.signal.aborted) {
          const batch: Record<string, { ok: boolean; ms?: number; level?: 'segment' | 'manifest' | 'head'; error?: string; codec?: string; timedOut?: boolean; kbps?: number; timestamp: number }> = {};
          await api.liveProbeStream(
            unprobed,
            (r) => {
              batch[r.url] = {
                ok: r.ok,
                ms: r.ms,
                level: r.level,
                error: r.error,
                codec: r.codec,
                timedOut: r.timedOut,
                kbps: r.kbps,
                timestamp: Date.now(),
              };
            },
            abortCtrl.signal
          );
          if (Object.keys(batch).length > 0) {
            useAppStore.getState().setLiveProbeResults(batch);
          }
        }
      });

      // 7. 周期性执行过期与容量淘汰检查，防止缓存超标
      tasks.push(async () => {
        await Promise.all([enforceSmartCacheQuota(), enforceQuota()]);
      });

      return tasks;
    };

    let lastCpuCheckAt = 0;
    let lastCpuStatus: SystemIdleStatus | null = null;
    let stepRunning = false;
    const isDesktopLocal = isLocalPlaybackHost();

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), delayMs);
    };

    const checkSystemCpu = async (): Promise<SystemIdleStatus | null> => {
      if (!isDesktopLocal || process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1') return null;
      const now = Date.now();
      if (lastCpuStatus && now - lastCpuCheckAt < 4000) return lastCpuStatus;
      try {
        const res = await fetch('/api/system/idle', {
          cache: 'no-store',
          signal: abortCtrl.signal,
        });
        if (!res.ok) return lastCpuStatus;
        const data = (await res.json()) as SystemIdleStatus;
        lastCpuStatus = data;
        lastCpuCheckAt = Date.now();
        return data;
      } catch {
        return lastCpuStatus;
      }
    };

    const runOneStep = (isTrayBg: boolean) => {
      if (cancelled || stepRunning) return;
      const tasks = buildTasks();
      if (tasks.length === 0) return;
      stepRunning = true;
      const task = tasks[cursorRef.current % tasks.length];
      cursorRef.current = (cursorRef.current + 1) % tasks.length;
      const completedRound = cursorRef.current === 0;
      const nextDelay = isTrayBg
        ? completedRound
          ? TRAY_ROUND_INTERVAL_MS
          : TRAY_STEP_INTERVAL_MS
        : completedRound
          ? FOREGROUND_ROUND_INTERVAL_MS
          : STEP_INTERVAL_MS;
      task()
        .catch(() => {})
        .finally(() => {
          stepRunning = false;
          scheduleNext(nextDelay);
        });
    };

    const tick = async () => {
      if (cancelled || stepRunning) return;
      const visible = typeof document !== 'undefined' && document.visibilityState === 'visible';
      const allowTrayBg = !visible && isDesktopLocal && process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1';

      if ((!visible && !allowTrayBg) || !canIdlePreCacheNow() || hasActiveMediaPlaying()) {
        scheduleNext(allowTrayBg ? TRAY_STEP_INTERVAL_MS : STEP_INTERVAL_MS);
        return;
      }

      if (visible) {
        const idleFor = Date.now() - lastActivityRef.current;
        if (idleFor < IDLE_THRESHOLD_MS) {
          scheduleNext(STEP_INTERVAL_MS);
          return;
        }
        const cpu = await checkSystemCpu();
        if (cancelled) return;
        if (cpu?.cpuBusy) {
          scheduleNext(FOREGROUND_BUSY_BACKOFF_MS);
          return;
        }
        cancelIdle = scheduleIdle(() => runOneStep(false));
        return;
      }

      // 窗口最小化到系统托盘（hidden）：严格以宿主机真实 CPU 闲置为前提执行低频预缓存
      const cpu = await checkSystemCpu();
      if (cancelled) return;
      if (!cpu || !cpu.cpuIdle) {
        scheduleNext(TRAY_BUSY_BACKOFF_MS);
        return;
      }
      runOneStep(true);
    };

    const onVisibilityChange = () => {
      if (cancelled || stepRunning) return;
      cancelIdle?.();
      cancelIdle = null;
      // 切入托盘后稍等 3 秒再采样 CPU 闲置状态；回到前台则按常规空闲节奏恢复
      const delay = document.visibilityState === 'hidden' ? 3000 : IDLE_THRESHOLD_MS;
      scheduleNext(delay);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    scheduleNext(IDLE_THRESHOLD_MS);
    return () => {
      cancelled = true;
      abortCtrl.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (timer) clearTimeout(timer);
      cancelIdle?.();
    };
  }, [checked, canView, pathname, queryClient, router]);

  return null;
}
