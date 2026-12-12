import { describe, expect, it } from 'vitest';
import {
  buildBiliStreamProxyUrl,
  buildRecapSearchQuery,
  cleanBiliTitle,
  formatBiliDuration,
  isAllowedBiliStreamHost,
  isValidBvid,
  normalizeBiliCover,
  normalizeRecapCategory,
  normalizeRecapDuration,
  normalizeRecapSort,
} from './recap-bili';
import { isNativeDirectMediaUrl } from './hls-loader';

describe('recap-bili helpers', () => {
  it('validates bvid format strictly', () => {
    expect(isValidBvid('BV1xx1yzAEu3')).toBe(true);
    expect(isValidBvid('BV1aTywzHERd')).toBe(true);
    expect(isValidBvid('av12345')).toBe(false);
    expect(isValidBvid('BV123')).toBe(false);
    expect(isValidBvid('BV1xx1yzAEu3/../etc')).toBe(false);
  });

  it('cleans Bilibili highlight markup and HTML entities', () => {
    expect(cleanBiliTitle('<em class="keyword">一口气看完</em>《庆余年》&amp;全集')).toBe(
      '一口气看完《庆余年》&全集'
    );
  });

  it('normalizes cover protocol to https', () => {
    expect(normalizeBiliCover('//i0.hdslb.com/bfs/archive/abc.jpg')).toBe(
      'https://i0.hdslb.com/bfs/archive/abc.jpg'
    );
    expect(normalizeBiliCover('http://i1.hdslb.com/a.jpg')).toBe('https://i1.hdslb.com/a.jpg');
    expect(normalizeBiliCover('')).toBe('');
  });

  it('formats minutes:seconds and numeric durations cleanly', () => {
    expect(formatBiliDuration('127:7')).toBe('2:07:07');
    expect(formatBiliDuration('45:8')).toBe('45:08');
    expect(formatBiliDuration(3665)).toBe('1:01:05');
    expect(formatBiliDuration(540)).toBe('9:00');
  });

  it('builds search queries with recap suffix unless already present', () => {
    expect(buildRecapSearchQuery('all', '')).toEqual({
      keyword: '一口气看完 电视剧',
      tids: 181,
    });
    expect(buildRecapSearchQuery('domestic', '庆余年')).toEqual({
      keyword: '庆余年 一口气看完 解说',
      tids: 181,
    });
    expect(buildRecapSearchQuery('us', '权力的游戏 解说')).toEqual({
      keyword: '权力的游戏 解说',
      tids: 181,
    });
    expect(buildRecapSearchQuery('anime', '进击的巨人')).toEqual({
      keyword: '进击的巨人 一口气看完 解说',
      tids: 0,
    });
  });

  it('normalizes filter params with safe defaults', () => {
    expect(normalizeRecapCategory('suspense')).toBe('suspense');
    expect(normalizeRecapCategory('unknown')).toBe('all');
    expect(normalizeRecapDuration('3')).toBe('3');
    expect(normalizeRecapDuration('99')).toBe('4');
    expect(normalizeRecapSort('pubdate')).toBe('pubdate');
    expect(normalizeRecapSort('bad')).toBe('totalrank');
  });

  it('restricts Bilibili stream proxy host allowlist', () => {
    expect(isAllowedBiliStreamHost('https://upos-sz-estgcos.bilivideo.com/upgcxcode/a.mp4')).toBe(true);
    expect(isAllowedBiliStreamHost('https://cn-gd-cm-01.bilivideo.cn/test.mp4')).toBe(true);
    expect(isAllowedBiliStreamHost('http://127.0.0.1:2033/api/status')).toBe(false);
    expect(isAllowedBiliStreamHost('https://evil.example.com/bilivideo.com/x.mp4')).toBe(false);
  });

  it('routes /api/recap/stream directly to native HTML5 video playback', () => {
    const streamUrl = buildBiliStreamProxyUrl('BV1xx1yzAEu3', 44384390905);
    expect(streamUrl).toBe('/api/recap/stream?bvid=BV1xx1yzAEu3&cid=44384390905');
    expect(isNativeDirectMediaUrl(streamUrl)).toBe(true);
  });
});
