'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAppStore } from '@/lib/store';
import {
  clearTvSessionOverride,
  collectVisibleFocusables,
  findNextFocusable,
  focusElementForTv,
  readTvQueryParam,
  resolveTvMode,
  type NavDirection,
} from '@/lib/tv-mode';
import { Icon, type IconName } from './icon';
import { TvSearchModal, type TvSearchScope } from './tv-search-modal';
import { closePlayerWindow } from '@/lib/desktop-window';
import { useMiniPlayerStore } from '@/lib/mini-player';
import { cn } from '@/lib/utils';

const TV_MODE_CHANGE_EVENT = 'lumina:tv-mode-change';

export function useTvMode(): boolean {
  const tvMode = useAppStore((s) => s.tvMode);
  const pathname = usePathname();
  const [active, setActive] = useState(false);

  useEffect(() => {
    const update = () => {
      const next = resolveTvMode(tvMode, readTvQueryParam());
      setActive(next);
    };
    update();
    window.addEventListener('popstate', update);
    window.addEventListener(TV_MODE_CHANGE_EVENT, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(TV_MODE_CHANGE_EVENT, update);
    };
  }, [tvMode, pathname]);

  return active;
}

const TV_NAV_ITEMS: Array<{
  id: string;
  label: string;
  href: string;
  matchCat?: string;
  icon: IconName;
  badge?: string;
}> = [
  { id: 'home', label: '精选首页', href: '/', icon: 'home' },
  { id: 'live', label: '电视直播', href: '/live', icon: 'bolt', badge: 'LIVE' },
  { id: 'recap', label: '剧集速看', href: '/?tab=discover&cat=__recap__', matchCat: '__recap__', icon: 'clock', badge: '全集' },
  { id: 'movie', label: '热门电影', href: '/?tab=discover&cat=%E7%94%B5%E5%BD%B1', matchCat: '电影', icon: 'search' },
  { id: 'tv', label: '热门剧集', href: '/?tab=discover&cat=%E7%94%B5%E8%A7%86%E5%89%A7', matchCat: '电视剧', icon: 'filter' },
  { id: 'shorts', label: '短剧大厅', href: '/shorts', icon: 'bolt' },
  { id: 'music', label: '音乐大厅', href: '/music', icon: 'bolt' },
];

const ARROW_KEYS = new Set<NavDirection>(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function TvShell() {
  const tvActive = useTvMode();
  const pathname = usePathname();
  const router = useRouter();
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchScope, setSearchScope] = useState<TvSearchScope>('vod');

  // 进入 TV 模式时自动关闭任何残留的 PC 独立悬浮播放器窗口，确保单屏全屏体验
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (tvActive) {
      document.documentElement.dataset.tv = '1';
      closePlayerWindow('vod');
      closePlayerWindow('live');
      closePlayerWindow('shorts');
      closePlayerWindow('music');
      useMiniPlayerStore.getState().closeMiniPlayer('vod');
      useMiniPlayerStore.getState().closeMiniPlayer('live');
    } else {
      delete document.documentElement.dataset.tv;
    }
    return () => {
      delete document.documentElement.dataset.tv;
    };
  }, [tvActive]);

  // 允许任意页面在 TV 模式下唤出对应范围的遥控器搜索弹窗
  useEffect(() => {
    const onOpenSearch = (e: Event) => {
      const detail = (e as CustomEvent<{ scope?: TvSearchScope }>).detail;
      setSearchScope(detail?.scope ?? 'vod');
      setSearchOpen(true);
    };
    window.addEventListener('lumina:open-tv-search', onOpenSearch);
    return () => window.removeEventListener('lumina:open-tv-search', onOpenSearch);
  }, []);

  // 全局遥控器空间导航（方向键 + OK 确认 + 返回键）
  useEffect(() => {
    if (!tvActive) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const isTextInput =
        activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable);

      if (ARROW_KEYS.has(e.key as NavDirection)) {
        // 文本输入框内允许左右键移动光标，仅上下键跳出输入框
        if (isTextInput && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;

        // 优先限定在当前打开的模态对话框内部导航
        const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
        const topDialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
        const scope: ParentNode = topDialog ?? document;
        const candidates = collectVisibleFocusables(scope).filter((c) => c.el !== activeEl);
        if (candidates.length === 0) return;

        if (!activeEl || activeEl === document.body || (topDialog && !topDialog.contains(activeEl))) {
          e.preventDefault();
          focusElementForTv(candidates[0].el);
          return;
        }

        const next = findNextFocusable(activeEl.getBoundingClientRect(), candidates, e.key as NavDirection);
        if (next) {
          e.preventDefault();
          focusElementForTv(next);
        }
        return;
      }

      if (e.key === 'Enter' && !isTextInput && activeEl && activeEl !== document.body) {
        if (activeEl.tagName !== 'A' && activeEl.tagName !== 'BUTTON') {
          e.preventDefault();
          activeEl.click();
        }
        return;
      }

      if ((e.key === 'Escape' || e.key === 'Backspace') && !isTextInput) {
        const dialogs = document.querySelectorAll('[role="dialog"]');
        if (dialogs.length > 0) return;
        const rail = document.querySelector<HTMLElement>('[data-tv-rail="1"]');
        if (rail && activeEl && !rail.contains(activeEl)) {
          const activeNav =
            rail.querySelector<HTMLElement>('[data-tv-rail-active="1"]') ||
            rail.querySelector<HTMLElement>('button, a');
          if (activeNav) {
            e.preventDefault();
            focusElementForTv(activeNav);
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tvActive]);

  // TV 模式切换页面时自动聚焦内容区第一个可操作元素，避免出现「进页面看不见光标」的盲区
  useEffect(() => {
    if (!tvActive) return;
    const t = setTimeout(() => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && activeEl !== document.body) return;
      const main = document.querySelector<HTMLElement>('main') ?? document.body;
      const candidates = collectVisibleFocusables(main).filter(
        (c) => !c.el.closest('[data-tv-rail="1"]')
      );
      if (candidates.length > 0) {
        focusElementForTv(candidates[0].el);
      }
    }, 120);
    return () => clearTimeout(t);
  }, [tvActive, pathname]);

  // 播放器独立页面不渲染左侧 TV 导航栏，保持全屏沉浸
  const hideRail = pathname === '/watch' || pathname === '/player-pop';
  if (!tvActive) return null;

  const exitTvMode = () => {
    clearTvSessionOverride();
    updateSettings({ tvMode: 'off' });
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.has('tv')) {
        url.searchParams.delete('tv');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
      window.dispatchEvent(new Event(TV_MODE_CHANGE_EVENT));
    }
  };

  const currentSearch = typeof window !== 'undefined' ? window.location.search : '';
  const currentParams = new URLSearchParams(currentSearch);
  const currentTab = currentParams.get('tab') || '';
  const currentCat = currentParams.get('cat') || '';

  return (
    <>
      {!hideRail && (
        <aside
          data-tv-rail="1"
          aria-label="TV 遥控导航"
          className="fixed left-0 top-0 bottom-0 z-40 w-44 bg-surface/95 backdrop-blur-md border-r border-line/80 flex flex-col py-4 px-2.5 select-none overflow-hidden"
        >
          <div className="flex items-center gap-2.5 px-2.5 pb-3.5 mb-2.5 border-b border-line/60 shrink-0">
            <span className="w-2.5 h-2.5 rounded-full bg-accent shadow-[0_0_10px_rgba(245,158,11,0.75)] shrink-0" />
            <div className="min-w-0">
              <div className="text-base font-bold text-content leading-tight truncate">光影 TV</div>
              <div className="text-[11px] text-accent/90 font-medium">遥控大屏模式</div>
            </div>
          </div>

          <nav className="flex-1 min-h-0 space-y-1 overflow-y-auto overflow-x-hidden pr-0.5 scrollbar-none">
            <button
              type="button"
              data-tv-focus="1"
              onClick={() => {
                const defaultScope: TvSearchScope =
                  pathname === '/live'
                    ? 'live'
                    : pathname === '/music'
                      ? 'music'
                      : currentCat === '__recap__'
                        ? 'recap'
                        : 'vod';
                setSearchScope(defaultScope);
                setSearchOpen(true);
              }}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-[14px] font-medium text-content/90 bg-chip/70 hover:bg-chip-hover transition-colors outline-none"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon name="search" className="w-4 h-4 shrink-0" />
                <span className="truncate">遥控搜片</span>
              </span>
            </button>
            {TV_NAV_ITEMS.map((item) => {
              const isActive = item.matchCat
                ? pathname === '/' && currentTab === 'discover' && currentCat === item.matchCat
                : item.href === '/'
                  ? pathname === '/' && currentTab !== 'discover'
                  : pathname === item.href;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-tv-focus="1"
                  data-tv-rail-active={isActive ? '1' : undefined}
                  onClick={() => router.push(item.href)}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-[14px] font-medium transition-colors outline-none',
                    isActive
                      ? 'bg-accent text-on-accent font-semibold shadow-sm'
                      : 'text-content/85 hover:bg-chip hover:text-content'
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon name={item.icon} className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge && (
                    <span
                      className={cn(
                        'text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0',
                        isActive ? 'bg-black/20 text-on-accent' : 'bg-accent/15 text-accent'
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="pt-3 mt-3 border-t border-line/60 space-y-1">
            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => window.dispatchEvent(new Event('lumina:open-watchlist'))}
                className="py-2 rounded-lg text-xs text-muted hover:text-content hover:bg-chip transition-colors outline-none"
                title="收藏"
              >
                收藏
              </button>
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => window.dispatchEvent(new Event('lumina:open-history'))}
                className="py-2 rounded-lg text-xs text-muted hover:text-content hover:bg-chip transition-colors outline-none"
                title="历史"
              >
                历史
              </button>
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => window.dispatchEvent(new Event('lumina:open-settings'))}
                className="py-2 rounded-lg text-xs text-muted hover:text-content hover:bg-chip transition-colors outline-none"
                title="设置"
              >
                设置
              </button>
            </div>
            <button
              type="button"
              data-tv-focus="1"
              onClick={exitTvMode}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs text-muted hover:text-content hover:bg-chip transition-colors outline-none"
            >
              <Icon name="close" className="w-3.5 h-3.5 shrink-0" />
              <span>退出 TV 模式</span>
            </button>
          </div>
        </aside>
      )}

      {!hideRail && (
        <div
          aria-hidden
          className="fixed bottom-3 right-4 z-30 pointer-events-none px-3 py-1.5 rounded-full bg-black/75 border border-white/10 text-[11px] text-white/80 backdrop-blur-sm"
        >
          方向键移动 · OK 确认 · 返回键回左侧导航
        </div>
      )}

      <TvSearchModal open={searchOpen} initialScope={searchScope} onClose={() => setSearchOpen(false)} />
    </>
  );
}
