import { describe, expect, it, vi } from 'vitest';
import {
  aggregateLatestBatches,
  matchesSportsSubFilter,
  pickSportsCategoryIds,
  raceFastBatches,
  sortFastVodSources,
  type LatestRawItem,
} from './latest-aggregate';

describe('raceFastBatches', () => {
  it('returns immediately once softDeadline elapses and minReady sources responded without waiting for hanging tail', async () => {
    let tailResolved = false;
    const onAllSettled = vi.fn();

    const makeFast = (title: string, delayMs: number) => async () => {
      await new Promise((r) => setTimeout(r, delayMs));
      return [title];
    };
    const hangingTail = async () => {
      await new Promise((r) => setTimeout(r, 150));
      tailResolved = true;
      return ['slow-tail'];
    };

    const t0 = Date.now();
    const batches = await raceFastBatches(
      [makeFast('a', 5), makeFast('b', 10), makeFast('c', 15), hangingTail],
      { minReady: 3, softDeadlineMs: 35, hardDeadlineMs: 300, onAllSettled }
    );
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(120);
    expect(batches.flat()).toEqual(expect.arrayContaining(['a', 'b', 'c']));
    expect(tailResolved).toBe(false);

    // Wait for background tail completion to fire cache-enrichment callback
    await new Promise((r) => setTimeout(r, 180));
    expect(tailResolved).toBe(true);
    expect(onAllSettled).toHaveBeenCalledTimes(1);
    expect(onAllSettled.mock.calls[0]?.[0]?.flat()).toContain('slow-tail');
  });

  it('returns early when all sources finish before softDeadline', async () => {
    const t0 = Date.now();
    const batches = await raceFastBatches(
      [async () => ['x'], async () => ['y']],
      { minReady: 3, softDeadlineMs: 500, hardDeadlineMs: 1000 }
    );
    expect(Date.now() - t0).toBeLessThan(150);
    expect(batches.flat()).toEqual(['x', 'y']);
  });
});

describe('sortFastVodSources, pickSportsCategoryIds & aggregateLatestBatches', () => {
  it('prioritizes healthy low-latency sources over untested and failing sources', () => {
    const sources = [{ key: 'dead' }, { key: 'untested' }, { key: 'slow-ok' }, { key: 'fast-ok' }];
    const sorted = sortFastVodSources(sources, {
      dead: { ok: false, timestamp: Date.now() },
      'slow-ok': { ok: true, ms: 900, timestamp: Date.now() },
      'fast-ok': { ok: true, ms: 120, timestamp: Date.now() },
    });
    expect(sorted.map((s) => s.key)).toEqual(['fast-ok', 'slow-ok', 'untested', 'dead']);
  });

  it('deduplicates titles and retains newest updatedAt metadata', () => {
    const b1: LatestRawItem[] = [
      {
        sourceKey: 's1',
        sourceName: '源1',
        vodId: '1',
        name: '测试大片',
        sourceUrl: 'https://a.example',
        updatedAt: 100,
      },
    ];
    const b2: LatestRawItem[] = [
      {
        sourceKey: 's2',
        sourceName: '源2',
        vodId: '2',
        name: '测试大片',
        pic: 'https://img.example/cover.jpg',
        remarks: 'HD',
        sourceUrl: 'https://b.example',
        updatedAt: 200,
      },
    ];
    const res = aggregateLatestBatches([b1, b2], true, 1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].sourceCount).toBe(2);
    expect(res.items[0].sourceKey).toBe('s2');
    expect(res.items[0].cover).toBe('https://img.example/cover.jpg');
  });

  it('extracts sports child categories ahead of root container nodes', () => {
    // 典型 MacCMS 树（豪华/虎牙）：父分类 40 下挂 41/42/43/44
    const hhzy = [
      { type_id: 1, type_pid: 0, type_name: '电影' },
      { type_id: 40, type_pid: 0, type_name: '体育赛事' },
      { type_id: 41, type_pid: 40, type_name: '足球' },
      { type_id: 42, type_pid: 40, type_name: '篮球' },
      { type_id: 43, type_pid: 40, type_name: '台球' },
      { type_id: 44, type_pid: 40, type_name: '其他赛事' },
    ];
    expect(pickSportsCategoryIds(hhzy)).toEqual(['42', '41', '43', '44']);

    // 无 type_pid 的平坦结构（无尽）：仍把篮球/足球排在通用体育赛事前面
    const wujin = [
      { type_id: 38, type_name: '体育赛事' },
      { type_id: 39, type_name: '篮球' },
      { type_id: 45, type_name: '足球' },
    ];
    expect(pickSportsCategoryIds(wujin)).toEqual(['39', '45', '38']);

    // 无子分类时兜底返回根体育分类
    const singleRoot = [{ type_id: 17, type_pid: 0, type_name: '体育' }];
    expect(pickSportsCategoryIds(singleRoot)).toEqual(['17']);

    // 按 subFilter 精准拆分足球 / 篮球 / 其他赛事，避免大类互相淹没
    expect(pickSportsCategoryIds(hhzy, 4, 'football')).toEqual(['41']);
    expect(pickSportsCategoryIds(hhzy, 4, 'basketball')).toEqual(['42']);
    expect(pickSportsCategoryIds(hhzy, 4, 'other')).toEqual(['43', '44']);

    expect(
      matchesSportsSubFilter({ title: '25-26赛季安徽省青少年足球联赛 蚌埠VS合肥', typeName: '足球' }, 'youth')
    ).toBe(true);
    expect(matchesSportsSubFilter({ title: '青少年警队', typeName: '剧情片' }, 'youth')).toBe(false);
    expect(matchesSportsSubFilter({ title: 'UNSEEN', typeName: '电影' }, 'nba')).toBe(false);
    expect(matchesSportsSubFilter({ title: '12月11日 NBA常规赛 火箭VS快船', typeName: '篮球' }, 'nba')).toBe(true);
  });
});
