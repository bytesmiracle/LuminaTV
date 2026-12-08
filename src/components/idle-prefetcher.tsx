'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { allLiveSources, useAppStore } from '@/lib/store';
import { shouldPrefetch } from '@/lib/video-prefetcher';
import { useAuth } from './auth';

const IDLE_THRESHOLD_MS = 3500;
const STEP_INTERVAL_MS = 1200;
const PREFETCH_STALE_MS = 8 * 60 * 1000;
const PLATFORMS = ['腾讯视频', '爱奇艺', '优酷', '芒果TV', '哔哩哔哩', 'Netflix'] as const;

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
 * 当用户停止交互超过 3.5 秒且当前不在视频播放页（/watch）时，利用浏览器空闲时间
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
    // 播放页优先保证视频带宽，不做后台预热；未鉴权（全站密码模式下）不发无效请求
    if (!checked || !canView || pathname === '/watch') return;

    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const buildTasks = (): Array<() => Promise<void>> => {
      const tasks: Array<() => Promise<void>> = [];

      // 1. 预取子菜单页面路由 chunk（一次性）
      if (!routesPrefetchedRef.current) {
        tasks.push(async () => {
          routesPrefetchedRef.current = true;
          router.prefetch('/live');
          router.prefetch('/?tab=discover');
          router.prefetch('/about');
        });
      }

      // 2. 首页各频道豆瓣片单（与 portal-home.tsx 共用完全一致的 queryKey）
      const doubanJobs: Array<{ key: unknown[]; type: 'movie' | 'tv'; tag: string }> = [
        { key: ['portal-movies'], type: 'movie', tag: '热门' },
        { key: ['portal-tv'], type: 'tv', tag: '热门' },
        { key: ['portal-anime'], type: 'tv', tag: '日本动画' },
        { key: ['portal-variety'], type: 'tv', tag: '综艺' },
        { key: ['portal-top-rated'], type: 'movie', tag: '豆瓣高分' },
      ];
      for (const job of doubanJobs) {
        tasks.push(async () => {
          await queryClient.prefetchQuery({
            queryKey: job.key,
            queryFn: () => api.douban(job.type, job.tag, 0, 16),
            staleTime: PREFETCH_STALE_MS,
          });
        });
      }

      // 3. 六大平台热播（腾讯 / 爱奇艺 / 优酷 / 芒果TV / B站 / Netflix）
      for (const platform of PLATFORMS) {
        tasks.push(async () => {
          await queryClient.prefetchQuery({
            queryKey: ['portal-platform-hot', platform, 'tv'],
            queryFn: () => api.platformHot({ platform, kind: 'tv', count: 12 }),
            staleTime: PREFETCH_STALE_MS,
          });
        });
      }

      // 4. 电视直播大厅频道列表预热（切到「电视直播」秒出频道）
      tasks.push(async () => {
        const state = useAppStore.getState();
        const enabledLive = allLiveSources(state).filter((s) => state.liveSelectedUrls.includes(s.url));
        if (enabledLive.length === 0) return;
        const keySig = enabledLive.map((s) => s.url).join('|');
        await queryClient.prefetchQuery({
          queryKey: ['livePlaylists', keySig],
          queryFn: async () => {
            const results = await Promise.allSettled(enabledLive.map((s) => api.livePlaylist(s.url)));
            return enabledLive.map((source, i) => ({ source, result: results[i] }));
          },
          staleTime: PREFETCH_STALE_MS,
        });
      });

      return tasks;
    };

    const tick = () => {
      if (cancelled) return;
      const idleFor = Date.now() - lastActivityRef.current;
      const visible = typeof document !== 'undefined' && document.visibilityState === 'visible';
      if (!visible || !shouldPrefetch() || idleFor < IDLE_THRESHOLD_MS) {
        timer = setTimeout(tick, STEP_INTERVAL_MS);
        return;
      }

      cancelIdle = scheduleIdle(() => {
        if (cancelled) return;
        const tasks = buildTasks();
        if (tasks.length === 0) return;
        const task = tasks[cursorRef.current % tasks.length];
        cursorRef.current = (cursorRef.current + 1) % tasks.length;
        // 跑完一轮后放慢检查频率，静默保鲜过期数据即可
        const nextDelay = cursorRef.current === 0 ? 60_000 : STEP_INTERVAL_MS;
        task()
          .catch(() => {})
          .finally(() => {
            if (!cancelled) timer = setTimeout(tick, nextDelay);
          });
      });
    };

    timer = setTimeout(tick, IDLE_THRESHOLD_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      cancelIdle?.();
    };
  }, [checked, canView, pathname, queryClient, router]);

  return null;
}
