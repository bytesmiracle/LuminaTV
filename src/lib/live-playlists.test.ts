import { describe, expect, it } from 'vitest';
import { loadLivePlaylists } from './live-playlists';
import type { LivePlaylistResponse } from './types';

const playlist = (name: string) => ({ name, channels: [], groups: [] }) as LivePlaylistResponse;
const sources = Array.from({ length: 10 }, (_, i) => ({ url: `https://s${i}.test/live.m3u` }));
const tick = () => new Promise((r) => setTimeout(r, 1));

describe('loadLivePlaylists', () => {
  it('同时请求不超过 4 个，给页面跳转和播放留出浏览器连接', async () => {
    let active = 0;
    let peak = 0;
    await loadLivePlaylists(sources, async (url) => {
      peak = Math.max(peak, ++active);
      await tick();
      active--;
      return playlist(url);
    });
    expect(peak).toBe(4);
  });

  it('每有订阅返回就给出当前结果，最终保持订阅原有顺序，失败的单独标记', async () => {
    const seen: number[] = [];
    const rows = await loadLivePlaylists(
      sources,
      async (url) => {
        await tick();
        if (url.includes('s3')) throw new Error('超时');
        return playlist(url);
      },
      { onProgress: (r) => seen.push(r.length) }
    );
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(rows.map((r) => r.source.url)).toEqual(sources.map((s) => s.url));
    expect(rows.filter((r) => r.result.status === 'rejected').map((r) => r.source.url)).toEqual([sources[3].url]);
  });

  it('离开页面后不再请求剩余订阅', async () => {
    const ctrl = new AbortController();
    let started = 0;
    const run = loadLivePlaylists(
      sources,
      async (url) => {
        started++;
        await tick();
        ctrl.abort();
        return playlist(url);
      },
      { signal: ctrl.signal }
    );
    await expect(run).rejects.toThrow();
    expect(started).toBe(4);
  });
});
