'use client';

import { useRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useBodyScrollLock, useFocusTrap } from './use-focus-trap';

/**
 * 破坏性操作确认弹窗（分级确认中的「重操作」）：
 * 删除整个订阅、导入配置覆盖全部数据、清空观看历史等不可逆或影响面大的操作，
 * 先弹出确认并说明影响面；轻操作（删单个源/单条历史）改用 Toast 撤销（Undo）。
 */

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 危险操作：确认按钮用红色，且默认焦点落在取消上，避免误回车 */
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // 危险操作默认聚焦「取消」；焦点在取消按钮上按原生回车安全取消，不再全局劫持 Enter
  useFocusTrap(open, panelRef, {
    initialFocusRef: danger ? cancelRef : confirmRef,
    onEscape: onCancel,
  });
  useBodyScrollLock(open);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 animate-fade-in" onClick={onCancel} aria-hidden />
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative bg-surface-raised rounded-xl w-full max-w-sm shadow-2xl p-5 animate-slide-up overscroll-contain outline-none"
      >
        <h2 className="text-base font-semibold text-content mb-2">{title}</h2>
        {message && <div className="text-sm text-muted leading-relaxed">{message}</div>}
        <div className="flex gap-2 justify-end mt-5">
          <button type="button" ref={cancelRef} className="btn-ghost text-sm" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            ref={confirmRef}
            className={cn(
              'btn text-sm',
              danger
                ? 'bg-danger-solid hover:bg-danger text-white'
                : 'bg-accent hover:bg-accent-hover text-on-accent'
            )}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
