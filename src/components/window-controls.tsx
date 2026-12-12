'use client';

import { cn } from '@/lib/utils';

interface WindowControlsProps {
  onMinimize?: () => void;
  onMaximize?: () => void;
  onClose: () => void;
  compact?: boolean;
  className?: string;
}

/**
 * 统一的无头独立窗口控制按钮组（最小化 / 最大化 / 关闭）：
 * 全部采用等比像素对齐 SVG（11x11，统一 1.4 线宽）与统一按钮热区，
 * 视觉与主窗体 Win11 标题栏保持完全一致，消除字符图标大小不一的问题。
 */
export function WindowControls({
  onMinimize,
  onMaximize,
  onClose,
  compact = false,
  className,
}: WindowControlsProps) {
  const btnCls = cn(
    'inline-flex items-center justify-center rounded-md text-muted hover:text-content hover:bg-hover transition-colors',
    compact ? 'w-6 h-6' : 'w-7 h-7'
  );
  const closeCls = cn(
    'inline-flex items-center justify-center rounded-md text-muted hover:text-white hover:bg-rose-600/90 transition-colors',
    compact ? 'w-6 h-6' : 'w-7 h-7'
  );
  const svgSize = compact ? 'w-2.5 h-2.5' : 'w-3 h-3';

  return (
    <div className={cn('inline-flex items-center gap-0.5 shrink-0', className)}>
      {onMinimize && (
        <button type="button" onClick={onMinimize} title="最小化" aria-label="最小化" className={btnCls}>
          <svg className={svgSize} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
            <line x1="2" y1="6" x2="10" y2="6" />
          </svg>
        </button>
      )}
      {onMaximize && (
        <button type="button" onClick={onMaximize} title="最大化 / 还原" aria-label="最大化或还原" className={btnCls}>
          <svg className={svgSize} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round">
            <rect x="2" y="2" width="8" height="8" rx="1" />
          </svg>
        </button>
      )}
      <button type="button" onClick={onClose} title="关闭窗口" aria-label="关闭窗口" className={closeCls}>
        <svg className={svgSize} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
          <line x1="2.2" y1="2.2" x2="9.8" y2="9.8" />
          <line x1="9.8" y1="2.2" x2="2.2" y2="9.8" />
        </svg>
      </button>
    </div>
  );
}
