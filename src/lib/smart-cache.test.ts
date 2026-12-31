import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, MediaCacheEntry } from './db';

const { memMediaCache, memHistory, memStorage } = vi.hoisted(() => ({
  memMediaCache: new Map<string, MediaCacheEntry>(),
  memHistory: [] as HistoryEntry[],
  memStorage: new Map<string, string>(),
}));

vi.stubGlobal('localStorage', {
  getItem: (k: string) => memStorage.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memStorage.set(k, v);
  },
  removeItem: (k: string) => {
    memStorage.delete(k);
  },
  clear: () => {
    memStorage.clear();
  },
});

vi.mock('./db', () => ({
  db: {
    mediaCache: {
      get: async (key: string) => memMediaCache.get(key),
      put: async (entry: MediaCacheEntry) => {
        memMediaCache.set(entry.key, entry);
      },
      update: async (key: string, patch: Partial<MediaCacheEntry>) => {
        const cur = memMediaCache.get(key);
        if (cur) memMediaCache.set(key, { ...cur, ...patch });
      },
      bulkPut: async (entries: MediaCacheEntry[]) => {
        for (const e of entries) memMediaCache.set(e.key, e);
      },
      bulkDelete: async (keys: string[]) => {
        for (const k of keys) memMediaCache.delete(k);
      },
      toArray: async () => Array.from(memMediaCache.values()),
      clear: async () => {
        memMediaCache.clear();
      },
    },
    history: {
      orderBy: () => ({
        reverse: () => ({
          limit: (n: number) => ({
            toArray: async () => memHistory.slice(0, n),
          }),
        }),
      }),
    },
    segmentMeta: {
      toArray: async () => [],
      clear: async () => {},
    },
  },
}));

import { db } from './db';
import { DEFAULT_CACHE_SETTINGS, normalizeCacheSettings, saveCacheSettings } from './video-cache';
import {
  clearAllSmartCache,
  enforceSmartCacheQuota,
  getSmartCache,
  getSmartCacheSummary,
  setSmartCache,
} from './smart-cache';

beforeEach(async () => {
  await clearAllSmartCache();
  memHistory.length = 0;
  memStorage.clear();
});

describe('CacheSettings & SmartCache 淘汰策略', () => {
  it('默认配置与边界钳制符合预期', () => {
    expect(DEFAULT_CACHE_SETTINGS.maxTotalBytes).toBe(512 * 1024 * 1024);
    expect(DEFAULT_CACHE_SETTINGS.metadataMaxBytes).toBe(64 * 1024 * 1024);
    expect(DEFAULT_CACHE_SETTINGS.metadataTtlMs).toBe(6 * 60 * 60 * 1000);
    expect(DEFAULT_CACHE_SETTINGS.videoTtlDays).toBe(7);
    expect(DEFAULT_CACHE_SETTINGS.evictionPolicy).toBe('pin-recent');
    expect(DEFAULT_CACHE_SETTINGS.shortsPreloadCount).toBe(6);

    const normalized = normalizeCacheSettings({
      metadataMaxBytes: 1,
      metadataTtlMs: 1,
      evictionPolicy: 'invalid' as never,
    });
    expect(normalized.metadataMaxBytes).toBe(8 * 1024 * 1024);
    expect(normalized.metadataTtlMs).toBe(30 * 60 * 1000);
    expect(normalized.evictionPolicy).toBe('pin-recent');
  });

  it('Stale-While-Revalidate：过期数据仍可秒读并标记 stale=true，清理后自动删除', async () => {
    await db.mediaCache.put({
      key: 'shorts:feed:expired',
      kind: 'shorts-feed',
      category: 'all',
      priority: 5,
      payload: JSON.stringify({ list: [{ id: 's1', title: '测试短剧' }] }),
      bytes: 128,
      createdAt: Date.now() - 10_000,
      lastAccess: Date.now() - 10_000,
      hitCount: 1,
      expiresAt: Date.now() - 1_000,
    });

    const hit = await getSmartCache<{ list: Array<{ id: string }> }>('shorts:feed:expired');
    expect(hit).not.toBeNull();
    expect(hit?.stale).toBe(true);
    expect(hit?.data.list[0]?.id).toBe('s1');

    const removed = await enforceSmartCacheQuota(undefined, { purgeExpiredOnly: true });
    expect(removed).toBe(1);
    const after = await getSmartCacheSummary();
    expect(after.entries).toBe(0);
  });

  it('pin-recent 策略在配额超出时优先保留高优在追条目，先淘汰低优旧条', async () => {
    const now = Date.now();
    await db.mediaCache.bulkPut([
      {
        key: 'vod:detail:watching_1',
        kind: 'vod-detail',
        category: 'watching',
        priority: 10,
        payload: JSON.stringify({ ok: true }),
        bytes: 6 * 1024 * 1024,
        createdAt: now - 50_000,
        lastAccess: now - 50_000,
        hitCount: 1,
        expiresAt: now + 3_600_000,
      },
      {
        key: 'shorts:feed:urban',
        kind: 'shorts-feed',
        category: 'urban',
        priority: 4,
        payload: JSON.stringify({ ok: true }),
        bytes: 6 * 1024 * 1024,
        createdAt: now - 10_000,
        lastAccess: now - 10_000,
        hitCount: 3,
        expiresAt: now + 3_600_000,
      },
    ]);

    const conf = saveCacheSettings({
      metadataMaxBytes: 8 * 1024 * 1024,
      evictionPolicy: 'pin-recent',
    });
    const removed = await enforceSmartCacheQuota(conf);
    expect(removed).toBe(1);
    expect(await db.mediaCache.get('vod:detail:watching_1')).toBeDefined();
    expect(await db.mediaCache.get('shorts:feed:urban')).toBeUndefined();
  });

  it('setSmartCache 正常写入并累计汇总', async () => {
    await setSmartCache('shorts:feed:all:p1', { list: [{ id: 'a' }] }, { kind: 'shorts-feed', category: 'all' });
    const sum = await getSmartCacheSummary();
    expect(sum.entries).toBe(1);
    expect(sum.shortsFeeds).toBe(1);
  });
});

describe('写入开销', () => {
  const opts = { kind: 'vod-detail' as const, category: 'x' };

  it('连续写入不会每次都读取整张缓存表', async () => {
    await setSmartCache('warm', 1, opts);
    const spy = vi.spyOn(db.mediaCache, 'toArray');
    for (let i = 0; i < 20; i++) await setSmartCache(`k${i}`, 'v', opts);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('累计超出上限时仍会淘汰，重复写同一条不虚增', async () => {
    saveCacheSettings({ ...DEFAULT_CACHE_SETTINGS, metadataMaxBytes: 8 * 1024 * 1024 });
    const big = 'x'.repeat(1024 * 1024); // 每条约 2MB
    for (let i = 0; i < 10; i++) await setSmartCache('same', big, opts);
    expect(memMediaCache.size).toBe(1);
    for (let i = 0; i < 6; i++) await setSmartCache(`big${i}`, big, opts);
    expect((await getSmartCacheSummary()).bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
  });
});
