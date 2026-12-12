import { describe, expect, it, vi } from 'vitest';
import { qualityKey } from './quality';
import type { SourceHealthEntry } from './store';
import {
  isVodEntryFailed,
  matchTitleCandidates,
  pickFastestPlayableCandidate,
  rankVodItems,
} from './source-rank';
import type { QualityEntry, QualityProbeResult, SearchResultItem, SourceConfig } from './types';

const makeSource = (key: string, name = key): SourceConfig => ({
  key,
  name,
  url: `https://${key}.example.com/api.php/provide/vod`,
});

const makeItem = (sourceKey: string, vodId: string, name = '测试电影'): SearchResultItem => ({
  sourceKey,
  sourceName: sourceKey,
  vodId,
  name,
});

describe('rankVodItems', () => {
  it('将探测失败或不可播源强制沉底，即使其搜索响应最快', () => {
    const items = [
      makeItem('fast-dead', '1'),
      makeItem('medium-unprobed', '2'),
      makeItem('verified-sd', '3'),
      makeItem('verified-1080', '4'),
    ];
    const qualities: Record<string, QualityEntry> = {
      [qualityKey('fast-dead', '1')]: { from: 'probe', error: 'HTTP 403', playable: false, ms: 40, timestamp: Date.now() },
      [qualityKey('verified-sd', '3')]: { from: 'probe', playable: true, ms: 260, timestamp: Date.now() },
      [qualityKey('verified-1080', '4')]: { from: 'probe', height: 1080, playable: true, ms: 320, timestamp: Date.now() },
    };
    const health: Record<string, SourceHealthEntry> = {
      'fast-dead': { ok: true, ms: 50, failStreak: 0, disableCount: 0, timestamp: Date.now() },
      'medium-unprobed': { ok: true, ms: 180, failStreak: 0, disableCount: 0, timestamp: Date.now() },
      'verified-sd': { ok: true, ms: 300, failStreak: 0, disableCount: 0, timestamp: Date.now() },
      'verified-1080': { ok: true, ms: 400, failStreak: 0, disableCount: 0, timestamp: Date.now() },
    };

    const ranked = rankVodItems(items, qualities, health);
    expect(ranked.map((r) => r.sourceKey)).toEqual([
      'verified-1080',
      'verified-sd',
      'medium-unprobed',
      'fast-dead',
    ]);
  });

  it('无误差仅 playable=false 的坏分片源也必须沉底', () => {
    const items = [makeItem('bad-seg', '1'), makeItem('good-unprobed', '2')];
    const qualities: Record<string, QualityEntry> = {
      [qualityKey('bad-seg', '1')]: { from: 'probe', playable: false, timestamp: Date.now() },
    };
    const health: Record<string, SourceHealthEntry> = {
      'bad-seg': { ok: true, ms: 80, failStreak: 0, disableCount: 0, timestamp: Date.now() },
      'good-unprobed': { ok: true, ms: 300, failStreak: 0, disableCount: 0, timestamp: Date.now() },
    };
    const ranked = rankVodItems(items, qualities, health);
    expect(ranked.map((r) => r.sourceKey)).toEqual(['good-unprobed', 'bad-seg']);
    expect(isVodEntryFailed(qualities[qualityKey('bad-seg', '1')])).toBe(true);
  });

  it('超过失败冷却期（TTL）的历史失败记录不再长期惩罚该源', () => {
    const now = 2_000_000_000_000;
    const expiredTs = now - 5 * 60 * 1000; // > QUALITY_FAIL_TTL_MS (2 min)
    const items = [makeItem('recovered', '1'), makeItem('slow', '2')];
    const qualities: Record<string, QualityEntry> = {
      [qualityKey('recovered', '1')]: { from: 'probe', playable: false, error: '超时', timestamp: expiredTs },
    };
    const health: Record<string, SourceHealthEntry> = {
      recovered: { ok: true, ms: 90, failStreak: 0, disableCount: 0, timestamp: now },
      slow: { ok: true, ms: 400, failStreak: 0, disableCount: 0, timestamp: now },
    };
    const ranked = rankVodItems(items, qualities, health, now);
    expect(ranked.map((r) => r.sourceKey)).toEqual(['recovered', 'slow']);
  });
});

describe('matchTitleCandidates', () => {
  it('精确片名优先，且排除已失败过的源', () => {
    const s1 = makeSource('s1');
    const s2 = makeSource('s2');
    const s3 = makeSource('s3');
    const list: SearchResultItem[] = [
      makeItem('s1', '10', '狂飙'),
      makeItem('s2', '20', '狂飙 第2季'),
      makeItem('s2', '21', '狂飙'),
      makeItem('s3', '30', '狂飙 解说版'),
    ];
    const matched = matchTitleCandidates(list, [s1, s2, s3], '狂飙', new Set(['s1']));
    expect(matched.map((c) => `${c.source.key}:${c.vodId}`)).toEqual(['s2:21', 's3:30']);
  });
});

describe('pickFastestPlayableCandidate', () => {
  it('跳过已出错或不可播流，挑选最先返回真实可播的候选源并写入缓存条目', async () => {
    const s1 = makeSource('s1');
    const s2 = makeSource('s2');
    const s3 = makeSource('s3');
    const onEntries = vi.fn();

    const { winner } = await pickFastestPlayableCandidate(
      [
        { source: s1, vodId: '1' },
        { source: s2, vodId: '2' },
        { source: s3, vodId: '3' },
      ],
      {
        qualities: {},
        sourceHealth: {
          s1: { ok: true, ms: 100, failStreak: 0, disableCount: 0, timestamp: Date.now() },
          s2: { ok: true, ms: 200, failStreak: 0, disableCount: 0, timestamp: Date.now() },
          s3: { ok: true, ms: 400, failStreak: 0, disableCount: 0, timestamp: Date.now() },
        },
        onEntries,
        settleWindowMs: 20,
        probeStream: async (items, onResult) => {
          expect(items.every((i) => i.verifyPlayable)).toBe(true);
          const outcomes: QualityProbeResult[] = [
            { sourceKey: 's1', vodId: '1', playable: false, error: '无效播放列表', ms: 90 },
            { sourceKey: 's2', vodId: '2', playable: true, height: 1080, ms: 180 },
            { sourceKey: 's3', vodId: '3', playable: true, height: 720, ms: 250 },
          ];
          for (const o of outcomes) onResult(o);
        },
      }
    );

    expect(winner?.source.key).toBe('s2');
    expect(onEntries).toHaveBeenCalledTimes(1);
  });

  it('命中已缓存 playable=true 的源时零等待直接返回，不再发网络请求', async () => {
    const s1 = makeSource('s1');
    const s2 = makeSource('s2');
    const probeStream = vi.fn();

    const { winner } = await pickFastestPlayableCandidate(
      [
        { source: s1, vodId: '1' },
        { source: s2, vodId: '2' },
      ],
      {
        qualities: {
          [qualityKey('s1', '1')]: { from: 'probe', playable: false, error: 'HTTP 404', timestamp: Date.now() },
          [qualityKey('s2', '2')]: { from: 'probe', playable: true, height: 720, ms: 220, timestamp: Date.now() },
        },
        sourceHealth: {},
        probeStream,
      }
    );

    expect(winner?.source.key).toBe('s2');
    expect(probeStream).not.toHaveBeenCalled();
  });
});
