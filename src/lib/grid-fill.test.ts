import { describe, expect, it } from 'vitest';
import {
  columnsForDiscoverWidth,
  columnsForHistoryWidth,
  columnsForPortalWidth,
  computeFullRowCount,
} from './grid-fill';

describe('columnsForPortalWidth', () => {
  it('matches Tailwind breakpoints for portal rails', () => {
    expect(columnsForPortalWidth(375)).toBe(2);
    expect(columnsForPortalWidth(639)).toBe(2);
    expect(columnsForPortalWidth(640)).toBe(4);
    expect(columnsForPortalWidth(767)).toBe(4);
    expect(columnsForPortalWidth(768)).toBe(5);
    expect(columnsForPortalWidth(1023)).toBe(5);
    expect(columnsForPortalWidth(1024)).toBe(6);
    expect(columnsForPortalWidth(1279)).toBe(6);
    expect(columnsForPortalWidth(1280)).toBe(7);
    expect(columnsForPortalWidth(1535)).toBe(7);
    expect(columnsForPortalWidth(1536)).toBe(8);
    expect(columnsForPortalWidth(1920)).toBe(8);
  });
});

describe('columnsForHistoryWidth & columnsForDiscoverWidth', () => {
  it('matches Tailwind breakpoints for history rail', () => {
    expect(columnsForHistoryWidth(400)).toBe(2);
    expect(columnsForHistoryWidth(640)).toBe(3);
    expect(columnsForHistoryWidth(768)).toBe(4);
    expect(columnsForHistoryWidth(1024)).toBe(6);
    expect(columnsForHistoryWidth(1536)).toBe(8);
  });

  it('matches Tailwind breakpoints for discover grid', () => {
    expect(columnsForDiscoverWidth(400)).toBe(3);
    expect(columnsForDiscoverWidth(640)).toBe(4);
    expect(columnsForDiscoverWidth(768)).toBe(6);
    expect(columnsForDiscoverWidth(1024)).toBe(8);
  });
});

describe('computeFullRowCount', () => {
  it('trims partial trailing rows to exact column multiples', () => {
    // 芒果TV 返回 12 条，8 列时只保留 1 个完整行（8 条），避免末尾 4 个空位
    expect(computeFullRowCount(12, 8, 2)).toBe(8);
    // 20 条在 7 列下展示 2 个完整行（14 条）
    expect(computeFullRowCount(20, 7, 2)).toBe(14);
    // 16 条在 6 列下展示 2 个完整行（12 条）
    expect(computeFullRowCount(16, 6, 2)).toBe(12);
    // 16 条在 5 列下展示 2 个完整行（10 条）
    expect(computeFullRowCount(16, 5, 2)).toBe(10);
    // 20 条在 8 列下展示 2 个完整行（16 条）
    expect(computeFullRowCount(20, 8, 2)).toBe(16);
  });

  it('keeps all items when total is smaller than a single row', () => {
    expect(computeFullRowCount(3, 8, 2)).toBe(3);
    expect(computeFullRowCount(1, 5, 2)).toBe(1);
  });

  it('handles zero or invalid bounds safely', () => {
    expect(computeFullRowCount(0, 8, 2)).toBe(0);
    expect(computeFullRowCount(10, 0, 2)).toBe(0);
    expect(computeFullRowCount(10, 5, 0)).toBe(0);
  });
});
