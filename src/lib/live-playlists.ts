import type { QueryClient } from '@tanstack/react-query';
import type { LivePlaylistResponse } from './types';

/**
 * 浏览器对同一站点只开约 6 条连接。直播订阅可能有几十个，且失败的要等十几秒，
 * 同时发出会把连接占满，页面跳转、播放都得排队，所以这里留出余量。
 */
const PLAYLIST_CONCURRENCY = 4;
/** 边加载边显示时的最短刷新间隔：每次刷新都要重新归类全部频道 */
const PROGRESS_INTERVAL_MS = 1000;

export interface LivePlaylistRow<S> {
  source: S;
  result: PromiseSettledResult<LivePlaylistResponse>;
}

/** 限量并发拉取直播订阅；onProgress 每次给出已返回的部分（保持订阅顺序） */
export async function loadLivePlaylists<S extends { url: string }>(
  sources: S[],
  fetchOne: (url: string, signal?: AbortSignal) => Promise<LivePlaylistResponse>,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (rows: LivePlaylistRow<S>[]) => void } = {}
): Promise<LivePlaylistRow<S>[]> {
  const rows: Array<LivePlaylistRow<S> | undefined> = new Array(sources.length).fill(undefined);
  const settled = () => rows.filter((r): r is LivePlaylistRow<S> => Boolean(r));
  let next = 0;
  const worker = async () => {
    while (next < sources.length && !signal?.aborted) {
      const i = next++;
      const [result] = await Promise.allSettled([fetchOne(sources[i].url, signal)]);
      if (signal?.aborted) return;
      rows[i] = { source: sources[i], result };
      onProgress?.(settled());
    }
  };
  await Promise.all(Array.from({ length: Math.min(PLAYLIST_CONCURRENCY, sources.length) }, worker));
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  }
  return settled();
}

export const livePlaylistsKey = (sources: { url: string }[]) => ['livePlaylists', sources.map((s) => s.url).join('|')];
/** 加载途中的部分结果，完整结果返回前供页面先行显示 */
export const livePlaylistsPartialKey = (sources: { url: string }[]) => ['livePlaylistsPartial', livePlaylistsKey(sources)[1]];

/** 直播页与后台预热共用的查询：无论由谁先发起，页面都能看到加载进度 */
export function livePlaylistsQuery<S extends { url: string }>(
  queryClient: QueryClient,
  sources: S[],
  fetchOne: (url: string, signal?: AbortSignal) => Promise<LivePlaylistResponse>
) {
  return {
    queryKey: livePlaylistsKey(sources),
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      let lastAt = 0;
      return loadLivePlaylists(sources, fetchOne, {
        signal,
        onProgress: (rows) => {
          const now = Date.now();
          if (now - lastAt < PROGRESS_INTERVAL_MS || !rows.some((r) => r.result.status === 'fulfilled')) return;
          lastAt = now;
          queryClient.setQueryData(livePlaylistsPartialKey(sources), rows);
        },
      });
    },
  };
}
