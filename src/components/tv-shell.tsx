'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAppStore } from '@/lib/store';
import {
  clearTvSessionOverride,
  collectVisibleFocusables,
  findNextFocusable,
  focusElementForTv,
  getCurrentTvFocused,
  isNativeTvDevice,
  markTvFocusElement,
  readTvQueryParam,
  resolveTvMode,
  type NavDirection,
} from '@/lib/tv-mode';
import { Icon, type IconName } from './icon';
import { useAuth } from './auth';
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
  { id: 'commentary', label: '电影解说', href: '/?tab=discover&cat=__commentary__', matchCat: '__commentary__', icon: 'clock', badge: '解说' },
  { id: 'movie', label: '热门电影', href: '/?tab=discover&cat=%E7%94%B5%E5%BD%B1', matchCat: '电影', icon: 'search' },
  { id: 'tv', label: '热门剧集', href: '/?tab=discover&cat=%E7%94%B5%E8%A7%86%E5%89%A7', matchCat: '电视剧', icon: 'filter' },
  { id: 'shorts', label: '短剧大厅', href: '/shorts', icon: 'bolt' },
  { id: 'music', label: '音乐大厅', href: '/music', icon: 'bolt' },
];

const ARROW_KEYS = new Set<NavDirection>(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function TvShell() {
  const tvActive = useTvMode();
  const { canOpenSettings } = useAuth();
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

      const activeEl = getCurrentTvFocused() ?? (document.activeElement as HTMLElement | null);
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
          const railActive = !topDialog
            ? document.querySelector<HTMLElement>('[data-tv-rail="1"] [data-tv-rail-active="1"]')
            : null;
          focusElementForTv(railActive ?? candidates[0].el);
          return;
        }

        const next = findNextFocusable(activeEl.getBoundingClientRect(), candidates, e.key as NavDirection);
        if (next) {
          e.preventDefault();
          focusElementForTv(next);
          return;
        }
        // 兜底：在右侧内容区最左一列按左键时，顺滑回到左侧导航激活项
        if (e.key === 'ArrowLeft' && !topDialog) {
          const rail = document.querySelector<HTMLElement>('[data-tv-rail="1"]');
          if (rail && !rail.contains(activeEl)) {
            const activeNav =
              rail.querySelector<HTMLElement>('[data-tv-rail-active="1"]') ||
              rail.querySelector<HTMLElement>('button, a');
            if (activeNav) {
              e.preventDefault();
              focusElementForTv(activeNav);
            }
          }
        }
        return;
      }

      if (e.key === 'Enter' && !isTextInput && activeEl && activeEl !== document.body) {
        e.preventDefault();
        activeEl.click();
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

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (target instanceof HTMLElement && target !== document.body && target !== document.documentElement) {
        markTvFocusElement(target);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [tvActive]);

  // TV 模式进入或切换页面时立即聚焦左侧激活菜单（或首个可操作元素），确保一进页面就能清楚看到高亮光标
  useEffect(() => {
    if (!tvActive) return;
    const t = setTimeout(() => {
      const existing = getCurrentTvFocused();
      if (existing && existing !== document.body) return;
      const railActive =
        document.querySelector<HTMLElement>('[data-tv-rail="1"] [data-tv-rail-active="1"]') ||
        document.querySelector<HTMLElement>('[data-tv-rail="1"] button');
      if (railActive) {
        focusElementForTv(railActive);
        return;
      }
      const main = document.querySelector<HTMLElement>('main') ?? document.body;
      const candidates = collectVisibleFocusables(main);
      if (candidates.length > 0) {
        focusElementForTv(candidates[0].el);
      }
    }, 150);
    return () => clearTimeout(t);
  }, [tvActive, pathname]);

  // 静态导出（Android APK）会带尾部斜杠（/watch/、/live/ 等），统一归一后再做路由判断
  const normPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  // 播放器独立页面不渲染左侧 TV 导航栏，保持全屏沉浸
  const hideRail = normPath === '/watch' || normPath === '/player-pop';

  // 同步全屏状态到 html[data-tv-full]，确保播放器页清零 body 的 padding-left
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (tvActive && hideRail) {
      document.documentElement.dataset.tvFull = '1';
    } else {
      delete document.documentElement.dataset.tvFull;
    }
    return () => {
      delete document.documentElement.dataset.tvFull;
    };
  }, [tvActive, hideRail]);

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
          className="fixed left-0 top-0 bottom-0 z-40 w-44 bg-[#121117] border-r border-white/10 flex flex-col py-4 px-2.5 select-none overflow-hidden"
        >
          <div className="flex items-center gap-2.5 px-2.5 pb-3.5 mb-2.5 border-b border-white/10 shrink-0">
            <span className="w-2.5 h-2.5 rounded-full bg-accent shrink-0" />
            <div className="min-w-0">
              <div className="text-base font-bold text-[#f5f2ed] leading-tight truncate">光影 TV</div>
              <div className="text-xs text-amber-400 font-medium">遥控大屏模式</div>
            </div>
          </div>

          <nav className="flex-1 min-h-0 space-y-1.5 overflow-y-auto overflow-x-hidden pr-0.5 scrollbar-none">
            <button
              type="button"
              data-tv-focus="1"
              onClick={() => {
                const defaultScope: TvSearchScope =
                  normPath === '/live'
                    ? 'live'
                    : normPath === '/music'
                      ? 'music'
                      : currentCat === '__recap__'
                        ? 'recap'
                        : 'vod';
                setSearchScope(defaultScope);
                setSearchOpen(true);
              }}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-[14px] font-medium bg-[#1e1b26] text-[#f5f2ed] border border-white/10 outline-none"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon name="search" className="w-4 h-4 shrink-0" />
                <span className="truncate">遥控搜片</span>
              </span>
            </button>
            {TV_NAV_ITEMS.map((item) => {
              const isActive = item.matchCat
                ? normPath === '/' && currentTab === 'discover' && currentCat === item.matchCat
                : item.href === '/'
                  ? normPath === '/' && currentTab !== 'discover'
                  : normPath === item.href;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-tv-focus="1"
                  data-tv-rail-active={isActive ? '1' : undefined}
                  onClick={() => router.push(item.href)}
                  className={cn(
                    'w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-[14px] font-medium outline-none border',
                    isActive
                      ? 'bg-accent text-[#120e07] border-amber-400 font-bold'
                      : 'bg-[#1a1822] text-[#f5f2ed] border-white/10'
                  )}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon name={item.icon} className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge && (
                    <span
                      className={cn(
                        'text-[11px] px-1.5 py-0.5 rounded font-semibold shrink-0',
                        isActive ? 'bg-black/20 text-[#120e07]' : 'bg-amber-500/20 text-amber-300'
                      )}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="pt-3 mt-3 border-t border-white/10 space-y-1.5">
            <div className={cn('grid gap-1', canOpenSettings ? 'grid-cols-3' : 'grid-cols-2')}>
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => window.dispatchEvent(new Event('lumina:open-watchlist'))}
                className="py-2 rounded-lg text-xs bg-[#1a1822] text-[#e5e2dc] border border-white/10 outline-none"
                title="收藏"
              >
                收藏
              </button>
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => window.dispatchEvent(new Event('lumina:open-history'))}
                className="py-2 rounded-lg text-xs bg-[#1a1822] text-[#e5e2dc] border border-white/10 outline-none"
                title="历史"
              >
                历史
              </button>
              {canOpenSettings && (
                <button
                  type="button"
                  data-tv-focus="1"
                  onClick={() => window.dispatchEvent(new Event('lumina:open-settings'))}
                  className="py-2 rounded-lg text-xs bg-[#1a1822] text-[#e5e2dc] border border-white/10 outline-none"
                  title="设置"
                >
                  设置
                </button>
              )}
            </div>
            {!isNativeTvDevice() && (
              <button
                type="button"
                data-tv-focus="1"
                onClick={exitTvMode}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs bg-[#1a1822] text-[#d6d3d1] border border-white/10 outline-none"
              >
                <Icon name="close" className="w-3.5 h-3.5 shrink-0" />
                <span>退出 TV 模式</span>
              </button>
            )}
          </div>
        </aside>
      )}

      {!hideRail && (
        <div
          aria-hidden
          className="fixed bottom-3 right-4 z-30 pointer-events-none px-3 py-1.5 rounded-full bg-[#121117]/95 border border-white/15 text-xs text-white/85"
        >
          方向键移动 · OK 确认 · 返回键回左侧导航
        </div>
      )}

      <TvSearchModal open={searchOpen} initialScope={searchScope} onClose={() => setSearchOpen(false)} />
    </>
  );
}
