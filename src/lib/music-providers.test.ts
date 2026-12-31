import { describe, it, expect } from 'vitest';
import {
  cleanBilibiliTitle,
  CURATED_RADIO_STATIONS,
  mapPlatformToLxSource,
  parseLxScriptMeta,
  parseLrc,
  sanitizeMusicFilename,
} from './music-providers';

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
    expect(CURATED_RADIO_STATIONS.every((r) => r.isRadio && /^https?:\/\//.test(r.directUrl || ''))).toBe(true);
  });

  it('cleans Bilibili highlighted search titles and HTML entities', () => {
    expect(cleanBilibiliTitle('【Hi-Res】<em class="keyword">周杰伦</em> - 晴天 &amp; 花海')).toBe(
      '【Hi-Res】周杰伦 - 晴天 & 花海'
    );
  });

  it('parses LX script metadata headers and maps platform codes', () => {
    const code = `/*!
 * @name 测试洛雪源
 * @description 支持无损试听解析
 * @version v1.2.3
 * @author Tester
 * @homepage https://example.com
 */`;
    expect(parseLxScriptMeta(code)).toEqual({
      name: '测试洛雪源',
      version: 'v1.2.3',
      author: 'Tester',
      description: '支持无损试听解析',
      homepage: 'https://example.com',
    });
    expect(mapPlatformToLxSource('netease')).toBe('wy');
    expect(mapPlatformToLxSource('tencent')).toBe('tx');
    expect(mapPlatformToLxSource('kugou')).toBe('kg');
    expect(mapPlatformToLxSource('bilibili')).toBeNull();
  });
});
