import { describe, it, expect } from 'vitest';
import { CURATED_RADIO_STATIONS, parseLrc, sanitizeMusicFilename } from './music-providers';

describe('music-providers', () => {
  it('parses standard and multi-timestamp LRC lyrics in order', () => {
    const raw = `
[00:12.50]第二句
[00:01.00][00:25.2]重复副歌
[ti:测试歌曲]
`;
    const lines = parseLrc(raw);
    expect(lines).toEqual([
      { time: 1, text: '重复副歌' },
      { time: 12.5, text: '第二句' },
      { time: 25.2, text: '重复副歌' },
    ]);
  });

  it('sanitizes unsafe filename characters', () => {
    expect(sanitizeMusicFilename('稻香 / 周杰伦: 2008*')).toBe('稻香 _ 周杰伦_ 2008_');
  });

  it('exposes curated 24/7 radio stations', () => {
    expect(CURATED_RADIO_STATIONS.length).toBeGreaterThanOrEqual(4);
    expect(CURATED_RADIO_STATIONS.every((r) => r.isRadio && r.directUrl?.startsWith('https://'))).toBe(true);
  });
});
