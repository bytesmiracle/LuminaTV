import { describe, expect, it } from 'vitest';
import { episodeList, episodeNavigation } from './episode-list';

describe('episodeList', () => {
  it('无标题和连续集数保留数字格，非连续编号保留原文', () => {
    expect(episodeList(undefined, 3).named).toBe(false);
    expect(episodeList(['第01集', '02'], 2).named).toBe(false);
    expect(episodeList(['01', '03'], 2).named).toBe(true);
  });

  it('显示上下期、嘉宾和日期，不推断缺失的期数', () => {
    const list = episodeList(['第20261112期上', '第20261112期下', '20261113', '真心话嘉宾'], 5);
    expect(list.labels).toEqual(['2026-11-12 · 上', '2026-11-12 · 下', '2026-11-13', '真心话嘉宾', '第 5 集']);
    expect(list.groups).toEqual(['正片', '正片', '未标注', '其他', '未标注']);
  });

  it('筛选时保留原下标，上一集、下一集跳过其他类型', () => {
    const list = episodeList(['第二期上', '加更版', '沉浸版', '第二期下', '抢鲜版', '花絮'], 6);
    expect(episodeNavigation(list, '正片', 0)).toEqual({
      indices: [0, 3], selected: '正片', prev: -1, next: 3,
    });
    expect(episodeNavigation(list, '正片', 3)).toMatchObject({ prev: 0, next: -1 });
    expect(episodeNavigation(list, '正片', 1)).toMatchObject({ prev: 0, next: 3 });
    expect(episodeNavigation(list, '不存在', 0).indices).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
