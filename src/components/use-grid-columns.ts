'use client';

import { useEffect, useLayoutEffect, useState } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * 订阅视口宽度变化并计算当前 Tailwind 响应式网格列数。
 * 使用 layoutEffect 在首帧绘制前同步列数，防止骨架屏与卡片行末出现闪烁空位。
 */
export function useGridColumns(
  mapWidthToCols: (width: number) => number,
  defaultCols: number
): number {
  const [cols, setCols] = useState<number>(defaultCols);

  useIsomorphicLayoutEffect(() => {
    const sync = () => {
      const next = mapWidthToCols(window.innerWidth);
      setCols((prev) => (prev === next ? prev : next));
    };
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, [mapWidthToCols]);

  return cols;
}
