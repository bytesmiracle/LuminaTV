'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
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
import { useMusicStore } from '@/lib/music-store';
import { allLiveSources, LIVE_PROBE_TTL_MS, useAppStore } from '@/lib/store';
import { enforceQuota } from '@/lib/video-cache';
import { useAuth } from './auth';

const IDLE_THRESHOLD_MS = 3500;
const STEP_INTERVAL_MS = 1400;
const PREFETCH_STALE_MS = 8 * 60 * 1000;
const PLATFORMS = ['腾讯视频', '爱奇艺', '优酷', '芒果TV', '哔哩哔哩', 'Netflix'] as const;
const SHORTS_PREWARM_CATEGORIES = ['all', 'liveaction', 'urban', 'ancient', 'anime2d3d'] as const;
const MUSIC_PREWARM_CHARTS = ['hot', 'douyin', 'new', 'bilibili'] as const;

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
        const keySig = enabledLive.map((s) => s.url).join('|');
        const playlists = await queryClient.fetchQuery({
          queryKey: ['livePlaylists', keySig],
          queryFn: async () => {
            const results = await Promise.allSettled(enabledLive.map((s) => api.livePlaylist(s.url)));
            return enabledLive.map((source, i) => ({ source, result: results[i] }));
          },
          staleTime: PREFETCH_STALE_MS,
        });
        const now = Date.now();
        const cachedProbe = useAppStore.getState().liveProbeResults;
        // 优先排列中文/央视/卫视/体育频道，分批每轮探活 20 个、累计保鲜 240 个，打开直播即满屏绿点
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
        const remainingBudget = Math.max(0, 240 - freshCount);
        const unprobed = unprobedRows.slice(0, Math.min(20, remainingBudget)).map((r) => r.url);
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

    const tick = () => {
      if (cancelled) return;
      const idleFor = Date.now() - lastActivityRef.current;
      const visible = typeof document !== 'undefined' && document.visibilityState === 'visible';
      if (!visible || !canIdlePreCacheNow() || idleFor < IDLE_THRESHOLD_MS) {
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
        const nextDelay = cursorRef.current === 0 ? 90_000 : STEP_INTERVAL_MS;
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
      abortCtrl.abort();
      if (timer) clearTimeout(timer);
      cancelIdle?.();
    };
  }, [checked, canView, pathname, queryClient, router]);

  return null;
}
