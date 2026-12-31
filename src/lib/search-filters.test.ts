import { describe, expect, it } from 'vitest';
import {
  groupMatchesStatus,
  groupMaxEpisodes,
  parseEpisodeCount,
  parseRemarksStatus,
} from './search-filters';
import type { SearchResultItem } from './types';

function makeItem(remarks?: string): SearchResultItem {
  return {
    sourceKey: 's1',
    sourceName: '测试源',
    vodId: '1',
    name: '测试剧',
    sourceUrl: 'https://example.com',
    remarks,
  };
}

describe('parseRemarksStatus', () => {
  it('识别连载中', () => {
    expect(parseRemarksStatus('更新至第12集')).toBe('ongoing');
    expect(parseRemarksStatus('更至24')).toBe('ongoing');
    expect(parseRemarksStatus('连载中')).toBe('ongoing');
  });

  it('识别已完结与正片', () => {
    expect(parseRemarksStatus('全40集')).toBe('completed');
    expect(parseRemarksStatus('已完结')).toBe('completed');
    expect(parseRemarksStatus('HD中字')).toBe('completed');
    expect(parseRemarksStatus('1080P正片')).toBe('completed');
  });

  it('空备注或无法识别时返回 unknown', () => {
    expect(parseRemarksStatus('')).toBe('unknown');
    expect(parseRemarksStatus(undefined)).toBe('unknown');
    expect(parseRemarksStatus('预告')).toBe('unknown');
  });
});

describe('parseEpisodeCount', () => {
  it('提取常见集数/期数格式', () => {
    expect(parseEpisodeCount('全40集')).toBe(40);
    expect(parseEpisodeCount('更新至第18集')).toBe(18);
    expect(parseEpisodeCount('更至24')).toBe(24);
    expect(parseEpisodeCount('第105话')).toBe(105);
    expect(parseEpisodeCount('12集全')).toBe(12);
    expect(parseEpisodeCount('HD中字')).toBe(0);
  });
});

describe('groupMatchesStatus & groupMaxEpisodes', () => {
  it('按分组内任意源命中状态并取最大集数', () => {
    const items = [makeItem('更新至12集'), makeItem('全24集')];
    expect(groupMatchesStatus(items, 'all')).toBe(true);
    expect(groupMatchesStatus(items, 'ongoing')).toBe(true);
    expect(groupMatchesStatus(items, 'completed')).toBe(true);
    expect(groupMaxEpisodes(items)).toBe(24);
  });
});
