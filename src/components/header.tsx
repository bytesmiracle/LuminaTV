'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Suspense, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ThemeToggle } from './theme';
import { HistoryPanel } from './history-panel';
import { WatchlistPanel } from './watchlist-panel';
import { requestShowDownloadManager } from '@/lib/download-events';
import { Icon, type IconName } from './icon';
import { SearchHistoryDropdown, useSearchHistory } from './search-history';
import { HeaderUpdatePill } from './update-banner';
import { BrandLogo } from './brand';
import { getCurrentAppVersion } from '@/lib/app-version';
import { BRAND } from '@/lib/brand';
import { useWatchlistStore } from '@/lib/watchlist';
import { useAuth } from './auth';
import { cn } from '@/lib/utils';

/** 设置中心体积较大，首次打开时才下载 */
const SourceManagerDrawer = dynamic(() => import('./source-manager').then((m) => m.SourceManagerDrawer), { ssr: false });

/** 独立子组件读取 URL tab 参数，避免静态页（如 /about）缺少 Suspense 边界 */
function DiscoverNavLink({ pathname }: { pathname: string }) {
  const sp = useSearchParams();
  const norm = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const isDiscover = norm === '/watch' || (norm === '/' && sp.get('tab') === 'discover');
  return (
    <HeaderLink href="/?tab=discover" active={isDiscover}>
      点播
    </HeaderLink>
  );
}

/** 顶部导航：Logo、搜索框（首页外）、历史、设置 */
export function Header({ showSearch = false }: { showSearch?: boolean }) {
  const router = useRouter();
  const rawPathname = usePathname();
  const pathname = rawPathname.length > 1 ? rawPathname.replace(/\/+$/, '') : rawPathname;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const watchlistCount = useWatchlistStore((s) => s.items.length);
  const { settingsOnlyAuth, passwordRequired, verified, canOpenSettings, openLogin } = useAuth();
  const handleOpenSettings = () => {
    closeMenu();
    if (!canOpenSettings) return;
    if (settingsOnlyAuth && passwordRequired && !verified) {
      openLogin(() => setSettingsOpen(true));
      return;
    }
    setSettingsOpen(true);
  };

  // 允许 TV 左侧大屏导航栏直接唤出设置 / 观看历史 / 收藏抽屉
  useEffect(() => {
    const onSettings = () => {
      if (!canOpenSettings) return;
      if (settingsOnlyAuth && passwordRequired && !verified) {
        openLogin(() => setSettingsOpen(true));
      } else {
        setSettingsOpen(true);
      }
    };
    const onHistory = () => setHistoryOpen(true);
    const onWatchlist = () => setWatchlistOpen(true);
    window.addEventListener('lumina:open-settings', onSettings);
    window.addEventListener('lumina:open-history', onHistory);
    window.addEventListener('lumina:open-watchlist', onWatchlist);
    return () => {
      window.removeEventListener('lumina:open-settings', onSettings);
      window.removeEventListener('lumina:open-history', onHistory);
      window.removeEventListener('lumina:open-watchlist', onWatchlist);
    };
  }, [canOpenSettings, settingsOnlyAuth, passwordRequired, verified, openLogin]);
  /** 移动端（<sm）折叠菜单：窄屏放不下 5 个导航项 + 3 个图标按钮 */
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  const headerSearchRef = useRef<HTMLInputElement>(null);
  // 与首页搜索框共用同一套「最近搜索」下拉逻辑
  const searchHistory = useSearchHistory(query);

  // 全局快捷搜索：按 / 或 Ctrl+K / Cmd+K 快速聚焦搜索框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const isCmdK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      const isSlash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !inEditable;
      if (!isCmdK && !isSlash) return;
      const inputEl =
        headerSearchRef.current ||
        document.querySelector<HTMLInputElement>('input[aria-label="搜索影片"], input[aria-label="搜索直播频道"]');
      if (!inputEl) return;
      e.preventDefault();
      inputEl.focus();
      inputEl.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const closeMenu = () => setMenuOpen(false);

  const submitSearch = (text: string) => {
    const q = text.trim().slice(0, 100);
    if (!q) return;
    searchHistory.close();
    closeMenu();
    router.push(`/?s=${encodeURIComponent(q)}`, { scroll: false });
    // 顶栏搜索一并写入最近搜索（此前只有首页会记录）
    searchHistory.record(q);
  };

  const pickHistory = (text: string) => {
    setQuery(text);
    submitSearch(text);
  };

  return (
    <>
      <header className="sticky top-0 z-40 bg-surface/85 backdrop-blur-md border-b border-line/80">
        <div className="w-full px-4 sm:px-6 lg:px-8 h-14 flex items-center gap-3 sm:gap-5">
          <div className="flex items-center gap-2 shrink-0">
            <Link href="/" aria-label={`${BRAND.fullTitle} 首页`} className="flex items-center shrink-0">
              <BrandLogo />
            </Link>
            <Link
              href="/about"
              title={`光影 LuminaTV v${getCurrentAppVersion()}`}
              className="hidden md:inline-flex items-center rounded-full border border-line/80 bg-chip/70 px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-faint hover:text-accent hover:border-accent/40 transition-colors"
            >
              v{getCurrentAppVersion()}
            </Link>
          </div>

          {showSearch && (
            <form
              className="flex-1 max-w-xl hidden sm:block"
              onSubmit={(e) => {
                e.preventDefault();
                submitSearch(query);
              }}
            >
              <div ref={searchHistory.containerRef} className="relative">
                <input
                  ref={headerSearchRef}
                  className={cn(
                    'input w-full h-9 pr-10',
                    // 展开时：上圆角与外框沿用聚焦样式，底边改为内部分隔线，与下拉拼成同一面板
                    searchHistory.visible &&
                      'rounded-b-none border-accent border-b-line bg-surface-raised focus-visible:ring-0'
                  )}
                  aria-label="搜索影片"
                  placeholder="搜索影片…（按 / 快捷搜索）"
                  value={query}
                  maxLength={100}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    searchHistory.resetActive();
                  }}
                  onFocus={searchHistory.onFocus}
                  onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                  role="combobox"
                  aria-expanded={searchHistory.visible}
                  aria-controls="header-search-history"
                  aria-autocomplete="list"
                  aria-activedescendant={
                    searchHistory.visible && searchHistory.activeIndex >= 0
                      ? `header-search-history-${searchHistory.activeIndex}`
                      : undefined
                  }
                />
                <button
                  type="submit"
                  aria-label="搜索"
                  title="搜索"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-muted hover:text-accent hover:bg-hover transition-colors"
                >
                  <Icon name="search" className="w-4 h-4" />
                </button>
                {searchHistory.visible && (
                  <SearchHistoryDropdown
                    id="header-search-history"
                    matches={searchHistory.matches}
                    activeIndex={searchHistory.activeIndex}
                    onPick={pickHistory}
                    onRemove={searchHistory.remove}
                    onClearAll={searchHistory.clearAll}
                  />
                )}
              </div>
            </form>
          )}

          {/* 窄屏占位：把导航推到右侧（桌面搜索框已用 flex-1 占位，这里只为 <sm 留白） */}
          <div className="flex-1 sm:hidden" />

          {/* 桌面 / 平板：完整导航（Logo 回精选门户首页，点播进多维筛选片库） */}
          <nav className="hidden sm:flex items-center gap-1 ml-auto">
            <HeaderUpdatePill />
            <Suspense
              fallback={
                <HeaderLink href="/?tab=discover" active={pathname === '/watch'}>
                  点播
                </HeaderLink>
              }
            >
              <DiscoverNavLink pathname={pathname} />
            </Suspense>
            <HeaderLink href="/live" active={pathname === '/live'}>
              直播
            </HeaderLink>
            <HeaderLink href="/music" active={pathname === '/music'}>
              音乐
            </HeaderLink>
            <HeaderLink href="/shorts" active={pathname === '/shorts'}>
              短剧
            </HeaderLink>
            <HeaderLink href="/about" active={pathname === '/about'}>
              关于
            </HeaderLink>
            <ThemeToggle />
            <IconButton label="追剧收藏" onClick={() => setWatchlistOpen(true)}>
              <span className="relative inline-flex">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
                </svg>
                {watchlistCount > 0 && (
                  <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-accent text-on-accent text-[11px] font-bold flex items-center justify-center tabular-nums">
                    {watchlistCount > 99 ? '99+' : watchlistCount}
                  </span>
                )}
              </span>
            </IconButton>
            <IconButton label="观看历史" onClick={() => setHistoryOpen(true)}>
              <Icon name="clock" />
            </IconButton>
            <IconButton label="下载管理" onClick={requestShowDownloadManager}>
              <Icon name="download" />
            </IconButton>
            {canOpenSettings && (
              <IconButton label="设置" onClick={handleOpenSettings}>
                <Icon name="gear" />
              </IconButton>
            )}
          </nav>

          {/* 手机：设置直接露出（仅管理员/本机可见，局域网共享访客自动隐藏），其余收进汉堡菜单 */}
          <div className="sm:hidden flex items-center gap-1 shrink-0">
            {/* 与菜单项一致：打开抽屉前先收起菜单，否则关掉设置后汉堡菜单还摊在那儿 */}
            {canOpenSettings && (
              <IconButton
                label="设置"
                onClick={handleOpenSettings}
              >
                <Icon name="gear" />
              </IconButton>
            )}
            <IconButton
              label={menuOpen ? '关闭菜单' : '打开菜单'}
              expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </IconButton>
          </div>
        </div>

        {/* 手机折叠菜单：链接 + 次要操作；点任一项后自动收起 */}
        {menuOpen && (
          <nav
            aria-label="主菜单"
            className="sm:hidden border-t border-line bg-surface/95 backdrop-blur px-3 py-2 pb-[calc(0.5rem_+_env(safe-area-inset-bottom))] animate-fade-in"
          >
            {/* 直播页顶栏有搜索框（<sm 隐藏）：这里补一个入口，进了直播页再搜频道 */}
            <div className="grid grid-cols-2 gap-1.5">
              <MenuRow href="/?tab=discover" active={pathname === '/watch'} icon="home" onNavigate={closeMenu}>
                点播
              </MenuRow>
              <MenuRow href="/live" active={pathname === '/live'} icon="bolt" onNavigate={closeMenu}>
                直播
              </MenuRow>
              <MenuRow href="/music" active={pathname === '/music'} icon="bolt" onNavigate={closeMenu}>
                音乐
              </MenuRow>
              <MenuRow href="/shorts" active={pathname === '/shorts'} icon="bolt" onNavigate={closeMenu}>
                短剧
              </MenuRow>
              <MenuRow href="/about" active={pathname === '/about'} icon="alert" onNavigate={closeMenu}>
                关于
              </MenuRow>
              <MenuAction
                icon="bolt"
                onClick={() => {
                  closeMenu();
                  setWatchlistOpen(true);
                }}
              >
                追剧收藏{watchlistCount > 0 ? ` (${watchlistCount})` : ''}
              </MenuAction>
              <MenuAction
                icon="clock"
                onClick={() => {
                  closeMenu();
                  setHistoryOpen(true);
                }}
              >
                观看历史
              </MenuAction>
              <MenuAction
                icon="download"
                onClick={() => {
                  closeMenu();
                  requestShowDownloadManager();
                }}
              >
                下载管理
              </MenuAction>
            </div>
            <div className="mt-1.5 flex items-center justify-between rounded-lg bg-chip px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted">外观主题</span>
                <span className="text-[11px] font-mono text-faint tabular-nums">v{getCurrentAppVersion()}</span>
              </div>
              <ThemeToggle />
            </div>
          </nav>
        )}
      </header>

      {settingsOpen && <SourceManagerDrawer open onClose={() => setSettingsOpen(false)} />}
      <HistoryPanel open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <WatchlistPanel open={watchlistOpen} onClose={() => setWatchlistOpen(false)} />
    </>
  );
}

function HeaderLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={cn(
        'px-2.5 py-1.5 rounded-md text-sm transition-colors',
        active ? 'text-content bg-hover' : 'text-muted hover:text-content'
      )}
    >
      {children}
    </Link>
  );
}

function IconButton({
  label,
  onClick,
  expanded,
  children,
}: {
  label: string;
  onClick: () => void;
  /** 展开态按钮（汉堡菜单）需要 aria-expanded 告知辅助技术 */
  expanded?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      className="tap inline-flex items-center justify-center p-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** 手机折叠菜单里的导航项（整行可点，40px 高） */
function MenuRow({
  href,
  active,
  icon,
  onNavigate,
  children,
}: {
  href: string;
  active: boolean;
  icon: IconName;
  onNavigate: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className={cn(
        'flex items-center gap-2 rounded-lg px-3 min-h-11 text-sm transition-colors',
        active ? 'bg-hover text-content' : 'text-muted hover:bg-hover hover:text-content'
      )}
    >
      <Icon name={icon} className="w-4 h-4 shrink-0" />
      {children}
    </Link>
  );
}

/** 手机折叠菜单里的动作项（打开抽屉，不是跳转） */
function MenuAction({
  icon,
  onClick,
  children,
}: {
  icon: IconName;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 rounded-lg px-3 min-h-11 text-sm text-muted hover:bg-hover hover:text-content transition-colors text-left"
    >
      <Icon name={icon} className="w-4 h-4 shrink-0" />
      {children}
    </button>
  );
}
