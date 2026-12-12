/**
 * 响应式网格满行计算工具：
 * 根据当前视口宽度与 Tailwind 断点推算列数，并将列表与骨架屏的数量收敛为列数的整数倍，
 * 避免不同窗口尺寸下末尾出现空白网格占位。
 */

export type WidthBreakpoint = readonly [minWidth: number, columns: number];

/** 首页推荐楼层网格：grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8 */
export const PORTAL_GRID_BREAKPOINTS: readonly WidthBreakpoint[] = [
  [1536, 8],
  [1280, 7],
  [1024, 6],
  [768, 5],
  [640, 4],
];

/** 首页「猜你在追 · 继续观看」网格：grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8 */
export const HISTORY_GRID_BREAKPOINTS: readonly WidthBreakpoint[] = [
  [1536, 8],
  [1024, 6],
  [768, 4],
  [640, 3],
];

/** 片库筛选 / 热榜页网格：grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 */
export const DISCOVER_GRID_BREAKPOINTS: readonly WidthBreakpoint[] = [
  [1024, 8],
  [768, 6],
  [640, 4],
];

/** 按降序断点匹配当前视口宽度对应的列数 */
export function columnsForWidth(
  width: number,
  breakpoints: readonly WidthBreakpoint[],
  fallback: number
): number {
  if (!Number.isFinite(width) || width <= 0) return fallback;
  for (const [minWidth, cols] of breakpoints) {
    if (width >= minWidth) return cols;
  }
  return fallback;
}

export function columnsForPortalWidth(width: number): number {
  return columnsForWidth(width, PORTAL_GRID_BREAKPOINTS, 2);
}

export function columnsForHistoryWidth(width: number): number {
  return columnsForWidth(width, HISTORY_GRID_BREAKPOINTS, 2);
}

export function columnsForDiscoverWidth(width: number): number {
  return columnsForWidth(width, DISCOVER_GRID_BREAKPOINTS, 3);
}

/**
 * 计算按满行截断后的展示数量：
 * - 当数据量 >= 单行列数时，向下取整为列数的整数倍（最多展示 maxRows 行），保证行末无空位；
 * - 当数据量不足 1 行时保留全部条目，避免整区消失。
 */
export function computeFullRowCount(total: number, cols: number, maxRows = 2): number {
  if (total <= 0 || cols <= 0 || maxRows <= 0) return 0;
  if (total < cols) return total;
  const fullRows = Math.min(maxRows, Math.floor(total / cols));
  return fullRows * cols;
}
