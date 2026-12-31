'use client';

import { useEffect, useRef, useState, type ComponentType } from 'react';
import { useToast } from './toast';

/**
 * 事件驱动的组件按需加载：首次收到 events 之一才下载组件代码，
 * 加载期间的事件先排队，组件挂载（监听器就绪）后按原顺序补发。
 * idleMs：没有事件时，多久后在后台预先加载。
 */
export function DeferredMount({
  events,
  load,
  idleMs,
}: {
  /** 必须是模块级常量，避免每次渲染重新注册 */
  events: readonly string[];
  load: () => Promise<ComponentType>;
  idleMs?: number;
}) {
  const { toast } = useToast();
  const [Component, setComponent] = useState<ComponentType | null>(null);
  const queue = useRef<CustomEvent[]>([]);

  useEffect(() => {
    if (Component) {
      // 子组件的 effect 先于父组件执行，此时它的监听器已经注册
      for (const e of queue.current.splice(0)) window.dispatchEvent(new CustomEvent(e.type, { detail: e.detail }));
      return;
    }
    let cancelled = false;
    let loading = false;
    const start = () => {
      if (loading) return;
      loading = true;
      load().then(
        (C) => {
          if (!cancelled) setComponent(() => C);
        },
        () => {
          loading = false;
          if (cancelled || queue.current.length === 0) return;
          queue.current = [];
          toast('功能加载失败，请检查网络后重试', 'error');
        }
      );
    };
    const onEvent = (e: Event) => {
      queue.current.push(e as CustomEvent);
      start();
    };
    for (const name of events) window.addEventListener(name, onEvent);
    const timer = idleMs === undefined ? undefined : window.setTimeout(start, idleMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, onEvent);
    };
  }, [Component, events, load, idleMs, toast]);

  return Component ? <Component /> : null;
}
