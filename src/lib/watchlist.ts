'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface WatchlistItem {
  title: string;
  cover?: string;
  year?: string;
  typeName?: string;
  rating?: string;
  addedAt: number;
}

interface WatchlistState {
  items: WatchlistItem[];
  toggle: (item: Omit<WatchlistItem, 'addedAt'>) => boolean;
  remove: (title: string) => void;
  clear: () => void;
}

const MAX_WATCHLIST = 200;

/**
 * 独立点播「想看 / 追剧收藏」状态仓库（localStorage 持久化）。
 * 与上游 store.ts 解耦，保证未来同步 LibreTV 上游时零冲突。
 */
export const useWatchlistStore = create<WatchlistState>()(
  persist(
    (set, get) => ({
      items: [],
      toggle: (entry) => {
        const key = entry.title.trim();
        if (!key) return false;
        const exists = get().items.some((i) => i.title === key);
        if (exists) {
          set((s) => ({ items: s.items.filter((i) => i.title !== key) }));
          return false;
        }
        set((s) => ({
          items: [
            { ...entry, title: key, addedAt: Date.now() },
            ...s.items.filter((i) => i.title !== key),
          ].slice(0, MAX_WATCHLIST),
        }));
        return true;
      },
      remove: (title) => set((s) => ({ items: s.items.filter((i) => i.title !== title) })),
      clear: () => set({ items: [] }),
    }),
    { name: 'luminatv-watchlist' }
  )
);
