import { describe, expect, it } from 'vitest';
import { mergeImportedHistory, normalizeImportedHistory, normalizeImportedProgress, type HistoryEntry } from './db';

const NOW = 1_800_000_000_000;
const entry = (id: string, timestamp: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: `s_${id}`,
  sourceKey: 's',
  vodId: id,
  title: id,
  episodeIndex: 0,
  totalEpisodes: 1,
  playbackPosition: 0,
  duration: 0,
  timestamp,
  ...extra,
});

describe('导入观看历史', () => {
  it('保留原有观看时间，且较新的记录优先保留', () => {
    const raw = Array.from({ length: 130 }, (_, i) => ({ sourceKey: 's', vodId: String(i), title: 't', timestamp: 1000 + i }));
    const list = normalizeImportedHistory(raw, NOW);
    expect(list).toHaveLength(100);
    expect(list[0]).toMatchObject({ id: 's_129', timestamp: 1129 });
    expect(list.at(-1)).toMatchObject({ id: 's_30', timestamp: 1030 });
  });

  it('兼容旧版字段；缺失或晚于当前的时间按当前时间处理', () => {
    const [a, b] = normalizeImportedHistory(
      [
        { sourceCode: 'old', vod_id: 7, title: '旧版', episodes: ['1', '2'] },
        { sourceKey: 's', vodId: 'f', title: '未来', timestamp: NOW * 2 },
        { title: '缺少定位信息' },
        null,
      ],
      NOW
    );
    expect(a).toMatchObject({ id: 'old_7', totalEpisodes: 2, timestamp: NOW });
    expect(b.timestamp).toBe(NOW);
  });

  it('与本机记录冲突时保留更近一次观看的那条', () => {
    const existing = [entry('a', 500, { episodeIndex: 9 }), entry('b', 100)];
    const merged = mergeImportedHistory(existing, [entry('a', 300, { episodeIndex: 2 }), entry('b', 200, { episodeIndex: 4 })]);
    expect(merged.map((h) => [h.vodId, h.episodeIndex])).toEqual([['a', 9], ['b', 4]]);
  });
});

describe('导入分集进度', () => {
  it('还原有效进度并丢弃损坏的条目', () => {
    expect(
      normalizeImportedProgress(
        [
          { key: 's_1_0', position: 60, duration: 1200, updatedAt: 5 },
          { key: '', position: 1, duration: 2, updatedAt: 3 },
          { key: 's_1_1', position: 'x', duration: 100 },
          { key: 's_1_2', position: 30, duration: 0 },
          null,
        ],
        NOW
      )
    ).toEqual([{ key: 's_1_0', position: 60, duration: 1200, updatedAt: 5 }]);
  });
});
