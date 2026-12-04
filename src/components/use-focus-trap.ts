'use client';

import { useEffect, useRef, type RefObject } from 'react';

/** 弹窗内可聚焦元素选择器 */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 全局活跃弹层栈：多层弹层叠加时（如 Drawer 内打开 ConfirmDialog / LoginModal），仅栈顶响应 Tab/Escape */
const trapStack: Array<RefObject<HTMLElement | null>> = [];

let scrollLockCount = 0;
let savedBodyOverflow = '';

/** 引用计数式 body 滚动锁，防止嵌套弹窗乱序卸载时把 overflow 永久锁死为 hidden */
export function useBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (scrollLockCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    scrollLockCount += 1;
    return () => {
      scrollLockCount = Math.max(0, scrollLockCount - 1);
      if (scrollLockCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }
    };
  }, [active]);
}

export interface FocusTrapOptions {
  /** 可选自定义初始聚焦目标（如 ConfirmDialog 危险态聚焦取消按钮） */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** 可选 Escape 关闭回调（仅在栈顶且无展开的 listbox 时触发） */
  onEscape?: () => void;
}

/**
 * 弹窗焦点管理：打开时入栈、记忆来源并把焦点移入，Tab 在栈顶容器内循环（不逃逸到背景或下层弹层），
 * 关闭后出栈并归还焦点。
 */
export function useFocusTrap(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options?: FocusTrapOptions
) {
  const restoreRef = useRef<HTMLElement | null>(null);
  const onEscapeRef = useRef(options?.onEscape);
  onEscapeRef.current = options?.onEscape;
  const initialFocusRef = options?.initialFocusRef;

  useEffect(() => {
    if (!active) return;
    trapStack.push(containerRef);
    restoreRef.current = document.activeElement as HTMLElement | null;
    const panel = containerRef.current;
    if (panel) {
      const target = initialFocusRef?.current ?? panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel;
      target.focus();
    }
    return () => {
      const idx = trapStack.lastIndexOf(containerRef);
      if (idx >= 0) trapStack.splice(idx, 1);
      restoreRef.current?.focus?.();
      restoreRef.current = null;
    };
  }, [active, containerRef, initialFocusRef]);

  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      // 仅最顶层弹层响应 Tab / Escape，彻底消除嵌套焦点劫持
      if (trapStack[trapStack.length - 1] !== containerRef) return;

      if (e.key === 'Escape' && onEscapeRef.current) {
        // 下拉菜单展开时 Escape 先交给 Dropdown 收起，避免误关整个抽屉
        if (document.querySelector('[role="listbox"]')) return;
        e.stopPropagation();
        onEscapeRef.current();
        return;
      }

      if (e.key !== 'Tab') return;
      const panel = containerRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.getClientRects().length > 0 || el === document.activeElement
      );
      if (nodes.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const current = document.activeElement;
      if (e.shiftKey) {
        if (current === first || !panel.contains(current)) {
          e.preventDefault();
          last.focus();
        }
      } else if (current === last || !panel.contains(current)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [active, containerRef]);
}
