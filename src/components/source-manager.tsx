'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from './confirm-dialog';
import { Dropdown, type DropdownOption } from './dropdown';
import { Icon, type IconName } from './icon';
import { LiveSourceManager } from './live-source-manager';
import { useBodyScrollLock, useFocusTrap } from './use-focus-trap';
import {
  HealthBadge,
  SearchInput,
  SectionTitle,
  SelectRow,
  TestBadge,
  ToggleRow,
  Switch,
  useSourceTests,
  type TestState,
} from './settings-shared';
import {
  clearVideoCache,
  enforceQuota,
  getCacheSummary,
  loadCacheSettings,
  saveCacheSettings,
  type CacheEvictionPolicy,
  type CacheSettings,
  type CacheSummary,
} from '@/lib/video-cache';
import {
  clearAllSmartCache,
  clearExpiredAllCaches,
  enforceSmartCacheQuota,
  getSmartCacheSummary,
  onSmartCacheChanged,
  runFullSmartPrewarmPass,
  type SmartCacheSummary,
} from '@/lib/smart-cache';
import { EmptyState, Spinner } from './states';
import { useSourceProbe } from './use-source-probe';
import { allLiveSources, isInDisabledSubscription, isSourceDisabled, keyBelongsToSubscription, resolveSource, subKeyPrefix, useAppFields, useAppStore } from '@/lib/store';
import type { SourceConfig } from '@/lib/types';
import { useToast } from './toast';
import { formatRelativeTime, hostnameOf, validateSourceUrl, cn } from '@/lib/utils';
import { exportConfig, importConfig } from '@/lib/db';
import { PERSIST_KEY } from '@/lib/persist-storage';
import { getCurrentAppVersion } from '@/lib/app-version';
import type { UpdaterStatus } from '@/lib/auto-updater';
import { copyToClipboard } from '@/lib/clipboard';
import { useAuth } from './auth';
import { api } from '@/lib/client-api';
import {
  flushServerSettingsSync,
  pushServerSettings,
  scheduleServerSettingsSync,
} from '@/lib/server-settings-client';
import { AUTO_REFRESH_MAX_FAIL_STREAK, syncSourceSubscription } from '@/lib/subscription-sync';
import {
  DOUBAN_NAME_MAX_LENGTH,
  DOUBAN_TAG_MAX_LENGTH,
  MAX_DOUBAN_CATEGORIES,
  type DoubanCategory,
} from '@/lib/douban-categories';
import { describeParseStats } from '@/lib/tvbox-parser';
import { buildTvboxConfig } from '@/lib/tvbox-export';

/**
 * 居中双栏大弹窗设置中心：
 * 左侧清晰分组直达（不再折叠两级标签），右侧宽敞内容区，支持键盘 ESC、焦点陷阱与上次标签记忆。
 */

type SettingsTab = 'subs' | 'vod' | 'live' | 'playback' | 'home' | 'security' | 'io';

interface NavGroup {
  group: string;
  items: { id: SettingsTab; label: string; desc: string; icon: IconName }[];
}

const SETTINGS_NAV: NavGroup[] = [
  {
    group: '源与订阅',
    items: [
      { id: 'subs', label: '订阅与更新', desc: '管理 GitHub Actions 每日巡检源与自定义远程订阅，一键拉取最新可用源', icon: 'refresh' },
      { id: 'vod', label: '点播源管理', desc: '勾选启用点播采集站、批量探活测速或手动添加自定义接口', icon: 'link' },
      { id: 'live', label: '直播源管理', desc: '管理电视直播 M3U 播放列表与 EPG 节目单来源', icon: 'bolt' },
    ],
  },
  {
    group: '观影体验',
    items: [
      { id: 'playback', label: '播放与缓存', desc: '配置广告过滤、自动连播、下一集提前缓冲与本地分片缓存空间', icon: 'bolt' },
      { id: 'home', label: '首页与显示', desc: '定制首页推荐榜单、自定义栏目以及海报封面图加载方式', icon: 'home' },
    ],
  },
  {
    group: '系统与安全',
    items: [
      { id: 'security', label: '安全与密码', desc: '修改设置访问密码、查看保护模式或立即重新锁定设置', icon: 'gear' },
      { id: 'io', label: '备份与恢复', desc: '导出/导入完整配置快照、导出 TVBox 配置或恢复出厂设置', icon: 'download' },
    ],
  },
];

const ALL_NAV_ITEMS = SETTINGS_NAV.flatMap((g) => g.items);
const TAB_STORAGE_KEY = 'lumina-settings-tab-v2';

export function SourceManagerDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('subs');
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { settingsOnlyAuth, passwordRequired, verified, logout } = useAuth();

  useBodyScrollLock(open);
  useFocusTrap(open, panelRef, { onEscape: onClose });

  // 管理员打开设置中心期间，自动将所有配置改动防抖同步到服务端（供局域网手机/平板/电视直接套用），关闭时立即落盘
  useEffect(() => {
    if (!open) return;
    if (passwordRequired && !verified) return;
    // 打开后立刻确保当前配置已同步一次（避免用户之前已调好但未写入过服务端文件）
    scheduleServerSettingsSync(400);
    const unsub = useAppStore.subscribe(() => {
      scheduleServerSettingsSync(600);
    });
    return () => {
      unsub();
      flushServerSettingsSync();
    };
  }, [open, passwordRequired, verified]);

  // 挂载后读取上次所在设置分栏
  useEffect(() => {
    try {
      const saved = localStorage.getItem(TAB_STORAGE_KEY) as SettingsTab | null;
      if (saved && ALL_NAV_ITEMS.some((t) => t.id === saved)) {
        setActiveTab(saved);
      }
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(TAB_STORAGE_KEY, activeTab);
    } catch {
      /* 忽略 */
    }
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [activeTab]);

  if (!open) return null;

  const currentMeta = ALL_NAV_ITEMS.find((t) => t.id === activeTab) ?? ALL_NAV_ITEMS[0];

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center p-2 sm:p-6 bg-black/65 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="设置中心"
        className="w-full max-w-4xl h-[90vh] sm:h-[82vh] max-h-[780px] bg-surface-raised border border-line rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-surface/60 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <Icon name="gear" className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-content leading-tight">设置中心</h2>
                <span className="inline-flex items-center rounded-full border border-line bg-chip px-2 py-0.5 text-xs font-mono tabular-nums text-muted">
                  v{getCurrentAppVersion()}
                </span>
              </div>
              <p className="text-xs text-muted truncate hidden sm:block">源订阅、播放缓冲、界面显示与安全密码一站管理</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {settingsOnlyAuth && passwordRequired && verified && (
              <button
                type="button"
                onClick={async () => {
                  flushServerSettingsSync();
                  await logout();
                  onClose();
                }}
                title="10 分钟无操作自动上锁，点此可立即重新锁定设置"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-500/15 text-amber-500 hover:bg-amber-500/25 border border-amber-500/30 transition-colors"
              >
                <span>🔒 立即锁定</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭设置"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:text-content hover:bg-hover transition-colors"
            >
              <Icon name="close" className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 主体双栏 */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* 左侧导航栏（桌面纵排 / 移动端顶部横滑） */}
          <nav
            aria-label="设置导航"
            className="md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-line bg-surface/35 p-2.5 md:p-3 overflow-x-auto md:overflow-y-auto overscroll-contain"
          >
            <div className="flex md:flex-col gap-1 md:gap-4 min-w-max md:min-w-0">
              {SETTINGS_NAV.map((group) => (
                <div key={group.group} className="flex md:flex-col gap-1">
                  <div className="hidden md:block px-2.5 pb-1 text-xs font-medium uppercase tracking-wider text-muted/80">
                    {group.group}
                  </div>
                  {group.items.map((item) => {
                    const active = item.id === activeTab;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveTab(item.id)}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors text-left',
                          active
                            ? 'bg-accent text-on-accent shadow-sm'
                            : 'text-muted hover:text-content hover:bg-hover'
                        )}
                      >
                        <Icon name={item.icon} className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </nav>

          {/* 右侧内容区 */}
          <div ref={contentRef} className="flex-1 min-w-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
            <div className="mb-5 pb-3.5 border-b border-line/70">
              <h3 className="text-base font-semibold text-content">{currentMeta.label}</h3>
              <p className="text-xs text-muted mt-1 leading-relaxed">{currentMeta.desc}</p>
            </div>

            {activeTab === 'subs' && <SourceSubscriptions />}
            {activeTab === 'vod' && <VodSourcesPanel />}
            {activeTab === 'live' && <LiveSourceManager />}
            {activeTab === 'playback' && <PlaybackPanel />}
            {activeTab === 'home' && (
              <div className="space-y-8">
                <HomePanel />
                <div className="pt-6 border-t border-line/70">
                  <ImagePanel />
                </div>
              </div>
            )}
            {activeTab === 'security' && <SecurityPanel onLocked={onClose} />}
            {activeTab === 'io' && <ConfigIoPanel />}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 安全与密码面板：在线修改访问密码并持久化至 .env，支持 10 分钟短时免密、一键锁定与局域网共享访客权限 */
function SecurityPanel({ onLocked }: { onLocked: () => void }) {
  const { settingsOnlyAuth, verified, hideLanGuestSettings, setHideLanGuestSettings, logout } = useAuth();
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [syncingServer, setSyncingServer] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!currentPassword) {
      setError('请输入当前密码');
      return;
    }
    if (newPassword.length < 4) {
      setError('新密码至少需要 4 位字符');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (newPassword === currentPassword) {
      setError('新密码不能与当前密码相同');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast(res.message || '密码修改成功', res.persisted ? 'success' : 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '修改密码失败';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-lg">
      <div className="rounded-xl border border-line bg-surface/50 p-4 flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-content">
            当前保护模式：{settingsOnlyAuth ? '观影免登录 · 仅设置需密码（10 分钟短时免密）' : '全站密码保护'}
          </div>
          <p className="text-xs text-muted mt-1 leading-relaxed">
            {settingsOnlyAuth
              ? '日常打开即可直接观影与看直播；输入密码解锁设置后 10 分钟内可连续调整，超时自动重新上锁，也可随时点右上角「🔒 立即锁定」。'
              : '访问站点与设置均需验证密码。'}
          </p>
        </div>
        {verified && (
          <button
            type="button"
            className="btn-ghost btn-sm shrink-0 text-xs"
            onClick={async () => {
              flushServerSettingsSync();
              await logout();
              onLocked();
            }}
          >
            立即锁定设置
          </button>
        )}
      </div>

      {process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' && (
        <div className="rounded-xl border border-line bg-surface/50 p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-content">局域网共享与访客权限</div>
              <p className="text-xs text-muted mt-1 leading-relaxed">
                你在本机/管理端调整的源、订阅、成人过滤、广告过滤与播放偏好会自动保存到服务端，手机/平板/电视通过局域网访问时自动套用，无需重新设置。
              </p>
            </div>
            <button
              type="button"
              disabled={syncingServer}
              className="btn-ghost btn-sm shrink-0 text-xs"
              onClick={async () => {
                setSyncingServer(true);
                try {
                  const ok = await pushServerSettings({ hideLanGuestSettings });
                  toast(ok ? '已同步当前设置到服务端，局域网设备刷新即生效' : '同步失败，请检查管理员登录状态', ok ? 'success' : 'error');
                } finally {
                  setSyncingServer(false);
                }
              }}
            >
              {syncingServer ? '同步中…' : '立即同步到服务端'}
            </button>
          </div>
          <div className="pt-2 border-t border-line/60">
            <ToggleRow
              label="局域网共享访客隐藏「设置」入口"
              description="开启后，非本机且未登录的局域网设备将隐藏设置按钮并严格按服务端配置运行；Docker/NAS 管理员远程访问时，在网址后加 ?admin=1 即可呼出管理员登录。"
              checked={hideLanGuestSettings}
              onChange={async (next) => {
                setHideLanGuestSettings(next);
                const ok = await pushServerSettings({ hideLanGuestSettings: next });
                toast(
                  ok
                    ? next
                      ? '已开启：局域网共享访客将隐藏设置入口'
                      : '已关闭：局域网访客可看到设置入口（仍需密码验证）'
                    : '保存失败，请检查管理员登录状态',
                  ok ? 'success' : 'error'
                );
              }}
            />
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-line bg-surface/40 p-4 sm:p-5">
        <SectionTitle title="修改访问密码" />
        <div className="space-y-3">
          <div>
            <label className="block text-xs text-muted mb-1">当前密码</label>
            <input
              type="password"
              className="input w-full"
              placeholder="输入当前密码"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-muted mb-1">新密码（至少 4 位）</label>
            <input
              type="password"
              className="input w-full"
              placeholder="输入新密码"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-muted mb-1">确认新密码</label>
            <input
              type="password"
              className="input w-full"
              placeholder="再次输入新密码"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>
        </div>
        {error && <p className="text-xs text-danger">{error}</p>}
        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-muted">修改后立即生效并自动写入配置文件，无需重启</span>
          <button
            type="submit"
            className="btn-primary btn-sm"
            disabled={submitting || !currentPassword || !newPassword || !confirmPassword}
          >
            {submitting ? '保存中…' : '保存新密码'}
          </button>
        </div>
      </form>

      <UpdaterStatusCard />
    </div>
  );
}

/** 版本与在线自动更新卡片：随时手动查新版本、查看下载进度或一键安装重启 */
function UpdaterStatusCard() {
  const { toast } = useToast();
  const [status, setStatus] = useState<UpdaterStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);

  const loadStatus = useCallback(async (force = false) => {
    setChecking(true);
    try {
      const res = await fetch(force ? '/api/updater?force=1' : '/api/updater', { cache: 'no-store' });
      if (res.ok) {
        setStatus((await res.json()) as UpdaterStatus);
      }
    } catch {
      /* 忽略 */
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  useEffect(() => {
    if (status?.state !== 'downloading') return;
    const t = window.setInterval(() => void loadStatus(false), 2000);
    return () => window.clearInterval(t);
  }, [status?.state, loadStatus]);

  const handleApply = async () => {
    setApplying(true);
    try {
      const res = await fetch('/api/updater', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply' }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !data.ok) {
        toast(data.message || data.error || '启动更新失败', 'error');
        setApplying(false);
        return;
      }
      toast(data.message || '正在安装更新并重启...', 'success');
      const waitReconnect = window.setInterval(async () => {
        try {
          const ping = await fetch('/api/status', { cache: 'no-store' });
          if (ping.ok) {
            window.clearInterval(waitReconnect);
            window.location.reload();
          }
        } catch { /* 重启等待 */ }
      }, 1500);
      window.setTimeout(() => window.clearInterval(waitReconnect), 90_000);
    } catch (err) {
      toast(err instanceof Error ? err.message : '更新请求失败', 'error');
      setApplying(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface/40 p-4 sm:p-5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <SectionTitle title="版本与自动更新" />
          <p className="text-xs text-muted mt-0.5">
            当前版本：<span className="font-mono font-semibold text-content">v{status?.currentVersion || getCurrentAppVersion()}</span>
            {status?.latestVersion && ` · 最新版本：v${status.latestVersion}`}
          </p>
        </div>
        <button
          type="button"
          disabled={checking || applying}
          onClick={() => void loadStatus(true)}
          className="btn-ghost btn-sm shrink-0 text-xs"
        >
          {checking ? '检查中…' : '立即检查更新'}
        </button>
      </div>

      {status?.state === 'up-to-date' && (
        <p className="text-xs text-emerald-400">当前已是最新版本，检测到新版本后将自动在后台静默预下载。</p>
      )}
      {status?.state === 'downloading' && (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-muted tabular-nums">
            <span>正在后台下载新版本 v{status.latestVersion}...</span>
            <span>{status.progress}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-chip overflow-hidden">
            <div className="h-full bg-accent transition-all" style={{ width: `${Math.max(5, status.progress)}%` }} />
          </div>
        </div>
      )}
      {status?.error && (
        <p className="text-xs text-danger">{status.error}</p>
      )}
      {!status?.canSelfUpdate && status?.selfUpdateHint && (
        <p className="text-xs text-amber-400">{status.selfUpdateHint}</p>
      )}
      {status?.state === 'ready' && status.latestVersion && status.canSelfUpdate && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-3 py-2">
          <span className="text-emerald-300">新版本 v{status.latestVersion} 安装包已就绪</span>
          <button
            type="button"
            disabled={applying}
            onClick={() => void handleApply()}
            className="btn-primary btn-sm shrink-0"
          >
            {applying ? '正在重启更新...' : '立即更新并重启'}
          </button>
        </div>
      )}
      {status?.latestVersion && !status.canSelfUpdate && status.releaseUrl && (
        <div className="flex justify-end">
          <a href={status.releaseUrl} target="_blank" rel="noreferrer" className="btn-primary btn-sm">
            前往 GitHub 下载 v{status.latestVersion}
          </a>
        </div>
      )}
    </div>
  );
}

// —— 点播源面板 ——

type VodFilter = 'all' | 'enabled' | 'disabled' | 'sub' | 'manual';

// 与直播源面板保持同一组筛选项与顺序：先状态（已启用 / 已停用），后来源（来自订阅 / 手动添加）
const VOD_FILTERS: { id: VodFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'enabled', label: '已启用' },
  { id: 'disabled', label: '已停用' },
  { id: 'sub', label: '来自订阅' },
  { id: 'manual', label: '手动添加' },
];

function VodSourcesPanel() {
  const store = useAppFields(
    'addCustomApi',
    'customAPIs',
    'envSources',
    'selectedKeys',
    'setSelectedKeys',
    'sourceHealth',
    'updateCustomApi',
    'yellowFilter',
  );
  const { toast } = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<VodFilter>('all');
  const { tests, runTest } = useSourceTests();
  const { progress, probe, cancel, isProbing } = useSourceProbe();

  const envKeys = useMemo(() => new Set(store.envSources.map((s) => s.key)), [store.envSources]);
  const all = useMemo(() => [...store.envSources, ...store.customAPIs], [store.envSources, store.customAPIs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((s) => {
      const fromSub = s.key.startsWith('sub_');
      // 已启用 = 勾选中且当前未被自动停用（即真正在参与搜索的源）
      if (filter === 'enabled' && !(store.selectedKeys.includes(s.key) && !isSourceDisabled(store, s.key))) return false;
      if (filter === 'disabled' && !isSourceDisabled(store, s.key)) return false;
      if (filter === 'sub' && !fromSub) return false;
      // 手动添加 = 既非订阅导入、也非部署者预置
      if (filter === 'manual' && (fromSub || envKeys.has(s.key))) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.url.toLowerCase().includes(q);
    });
  }, [all, query, filter, store, envKeys]);

  const visibleKeys = filtered.map((s) => s.key);
  const allSelected = visibleKeys.length > 0 && visibleKeys.every((k) => store.selectedKeys.includes(k));

  const toggleAll = () => {
    if (allSelected) {
      store.setSelectedKeys(store.selectedKeys.filter((k) => !visibleKeys.includes(k)));
      return;
    }
    // 成人过滤开启时成人源不可勾选，与行内复选框保持一致
    const eligible = filtered.filter((s) => !(s.isAdult && store.yellowFilter)).map((s) => s.key);
    const skipped = filtered.length - eligible.length;
    store.setSelectedKeys([...new Set([...store.selectedKeys, ...eligible])]);
    if (skipped > 0) toast(`已启用 ${eligible.length} 个；${skipped} 个成人源因过滤开启被跳过`, 'info');
  };

  const runAll = async () => {
    if (isProbing) {
      cancel();
      return;
    }
    const result = await probe(filtered.map((s) => ({ key: s.key, url: s.url })));
    if (!result) return; // 被取消则无汇总
    toast(`测活完成：${result.ok}/${result.total} 个可用`, result.ok === result.total ? 'success' : 'info');
  };

  /** 一键恢复被自动停用的源（仅「已停用」筛选下提供） */
  const restoreAll = () => {
    const keys = filtered.filter((s) => isSourceDisabled(store, s.key)).map((s) => s.key);
    if (keys.length === 0) return;
    keys.forEach((k) => useAppStore.getState().clearSourceHealth(k));
    toast(`已恢复 ${keys.length} 个源`, 'success');
  };

  const empty = store.envSources.length === 0 && store.customAPIs.length === 0;

  return (
    <section>
      <SectionTitle
        title="点播源"
        hint={empty ? undefined : `共 ${all.length} 个 · 已启用 ${all.filter((s) => store.selectedKeys.includes(s.key)).length}`}
        extra={
          <button className="btn-primary btn-sm" onClick={() => setEditing('__new__')}>
            <Icon name="plus" className="w-3.5 h-3.5" />
            添加 API
          </button>
        }
      />

      <SourceForm
        visible={editing === '__new__'}
        onCancel={() => setEditing(null)}
        onSubmit={(data) => {
          store.addCustomApi(data);
          setEditing(null);
        }}
      />

      {empty && editing !== '__new__' ? (
        <EmptyState
          icon="link"
          title="还没有添加任何点播源"
          description="添加一个 Apple CMS 采集站 API 即可开始搜索影片；也可到「数据源订阅」一次导入点播源与直播源"
          action={
            <button className="btn-primary btn-sm" onClick={() => setEditing('__new__')}>
              添加第一个点播源
            </button>
          }
        />
      ) : (
        <>
          <div className="space-y-2 mb-3">
            <SearchInput value={query} onChange={setQuery} placeholder="搜索名称或地址" />
            <div className="flex flex-wrap items-center gap-1">
              {VOD_FILTERS.map((f) => (
                <button
                  key={f.id}
                  className={cn(
                    'chip',
                    filter === f.id ? 'bg-accent/10 text-accent font-medium' : 'text-muted hover:text-content hover:bg-hover'
                  )}
                  onClick={() => setFilter(f.id)}
                  aria-pressed={filter === f.id}
                >
                  {f.label}
                </button>
              ))}
              <span className="ml-auto text-xs text-faint">显示 {filtered.length} 个</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn-ghost btn-sm" onClick={toggleAll} disabled={filtered.length === 0}>
                {allSelected ? '全部停用' : '全部启用'}
              </button>
              <button
                className="btn-ghost btn-sm"
                onClick={runAll}
                disabled={filtered.length === 0}
              >
                {isProbing ? '取消测活' : '批量测活'}
              </button>
              {/* 查看「已停用」时提供一键恢复，省去逐个点击 */}
              {filter === 'disabled' && (
                <button className="btn-ghost btn-sm" onClick={restoreAll} disabled={filtered.length === 0}>
                  全部恢复
                </button>
              )}
            </div>
            {progress && (
              <div className="flex items-center gap-2 text-xs text-muted">
                <div className="flex-1 h-1.5 bg-chip rounded-full overflow-hidden">
                  <div
                    className="h-full bg-accent transition-[width] duration-200"
                    style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
                  />
                </div>
                <span className="tabular-nums shrink-0">
                  {progress.done}/{progress.total} · 可用 {progress.ok}
                  {formatEta(progress.done, progress.total, progress.startedAt)}
                </span>
                <button className="btn-ghost btn-sm shrink-0" onClick={cancel}>
                  取消
                </button>
              </div>
            )}
          </div>

          {filtered.length === 0 ? (
            <EmptyState variant="plain" title="没有符合条件的源" />
          ) : (
            <ul className="space-y-2">
              {filtered.map((source) => (
                <VodSourceRow
                  key={source.key}
                  api={source}
                  isEnv={envKeys.has(source.key)}
                  editing={editing === source.key}
                  onEdit={setEditing}
                  onCancelEdit={() => setEditing(null)}
                  onUpdate={(data) => {
                    store.updateCustomApi(source.key, data);
                    setEditing(null);
                  }}
                  testState={tests[source.key]}
                  onTest={() =>
                    runTest(source.key, async () => {
                      const r = await api.testSource(source.url);
                      // 手动测试也写入健康度，与搜索 / 批量测活共用同一份模型（不再存在两套健康度）
                      useAppStore.getState().recordSourceHealth([
                        { sourceKey: source.key, ok: r.ok, ms: r.ms, error: r.error, list: [] },
                      ]);
                      return r;
                    })
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function formatEta(done: number, total: number, startedAt: number): string {
  if (done <= 0 || done >= total) return '';
  const elapsed = Date.now() - startedAt;
  const remainSec = Math.max(0, Math.round((elapsed / done) * (total - done) / 1000));
  return remainSec > 0 ? ` · 约 ${remainSec}s` : '';
}

/** 单条点播源行：勾选 / 名称标签 / 健康度 / 探活 / 编辑删除（订阅源与预置源按来源限制操作） */
function VodSourceRow({
  api,
  isEnv,
  editing,
  onEdit,
  onCancelEdit,
  onUpdate,
  testState,
  onTest,
}: {
  api: SourceConfig;
  isEnv: boolean;
  editing: boolean;
  onEdit: (key: string) => void;
  onCancelEdit: () => void;
  onUpdate: (data: { name: string; url: string; detail?: string; isAdult?: boolean }) => void;
  testState?: TestState;
  onTest: () => void;
}) {
  const selected = useAppStore((s) => s.selectedKeys.includes(api.key));
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const toast = useToast().toast;
  const fromSubscription = api.key.startsWith('sub_');
  const adultBlocked = !!api.isAdult && yellowFilter;

  const remove = () => {
    const snapshot = useAppStore.getState().removeCustomApi(api.key);
    if (!snapshot) return;
    // 轻操作：不做确认弹窗，给 6 秒撤销窗口
    toast(`已移除「${api.name}」`, 'info', {
      action: {
        label: '撤销',
        onClick: () => {
          const ok = useAppStore.getState().restoreCustomApi(snapshot);
          toast(ok ? '已恢复' : '恢复失败：该源位置已被重新占用', ok ? 'success' : 'warning');
        },
      },
    });
  };

  if (editing) {
    return (
      <li className="bg-card rounded-lg p-3">
        <SourceForm visible initial={api} onCancel={onCancelEdit} onSubmit={onUpdate} />
      </li>
    );
  }

  return (
    <li
      className={cn(
        'bg-card rounded-lg p-3 transition-colors hover:bg-hover/50',
        // 未勾选 = 不参与搜索：整行淡显，长列表里才能一眼扫出哪些没启用
        !selected && 'opacity-70'
      )}
    >
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          className="h-4 w-4 accent-accent shrink-0"
          checked={selected}
          onChange={() => useAppStore.getState().toggleSourceSelected(api.key)}
          disabled={adultBlocked}
          title={adultBlocked ? '成人内容过滤开启中，需先关闭过滤才能启用此源' : undefined}
          aria-label={`选择 ${api.name}`}
        />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-content truncate">
            {api.name}
            {api.isAdult && <span className="text-pink-400 text-xs ml-1">(18+)</span>}
            {isEnv && (
              <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded bg-chip text-faint align-middle">
                部署者预置
              </span>
            )}
            {fromSubscription && (
              <span
                className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded bg-accent/10 text-accent align-middle"
                title="来自数据源订阅，重新同步时此源的名称/地址会以订阅内容为准"
              >
                订阅
              </span>
            )}
          </div>
          <div className="text-xs text-faint truncate">{api.url}</div>
        </div>
        <HealthBadge sourceKey={api.key} />
        <TestBadge
          state={testState}
          onTest={onTest}
          title="测试可用性（搜索耗时与结果量）"
          badgeWhenOk={({ ms }) => `✓ ${ms}ms`}
        />
        {!isEnv &&
          (fromSubscription ? (
            // 订阅源由远端列表管理：编辑会被下次同步覆盖、删除会复活，故置为禁用态并说明去处
            <>
              <button
                className="rounded-md p-2 text-muted/30 cursor-not-allowed shrink-0"
                disabled
                aria-label="订阅源不可单独编辑"
                title="该源来自订阅，修改会在下次同步时被覆盖；请修改远端订阅后重新同步"
              >
                <Icon name="edit" className="w-4 h-4" />
              </button>
              <button
                className="rounded-md p-2 text-muted/30 cursor-not-allowed shrink-0"
                disabled
                aria-label="订阅源不可单独删除"
                title="该源来自订阅，单独删除会在下次同步时恢复；请到「数据源订阅」删除整个订阅"
              >
                <Icon name="trash" className="w-4 h-4" />
              </button>
            </>
          ) : (
            <>
              <button
                className="rounded-md p-2 text-muted transition-colors hover:bg-hover hover:text-accent shrink-0"
                onClick={() => onEdit(api.key)}
                aria-label="编辑"
                title="编辑"
              >
                <Icon name="edit" className="w-4 h-4" />
              </button>
              <button
                className="rounded-md p-2 text-muted transition-colors hover:bg-hover hover:text-danger shrink-0"
                onClick={remove}
                aria-label="删除"
                title="移除（可在提示中撤销）"
              >
                <Icon name="trash" className="w-4 h-4" />
              </button>
            </>
          ))}
      </div>
    </li>
  );
}

// —— 偏好设置面板 ——

function PlaybackPanel() {
  const store = useAppFields(
    'adFilter',
    'autoSkipSegments',
    'autoplayNext',
    'clearAllSkipMarks',
    'miniPlayerAutoPlay',
    'miniProgressBar',
    'proxyPlayback',
    'skipMarks',
    'updateSettings',
    'volumeBoost',
  );
  const { toast } = useToast();
  const [clearMarksOpen, setClearMarksOpen] = useState(false);
  const markCount = Object.keys(store.skipMarks).length;
  return (
    <section>
      <SectionTitle title="播放与过滤" />
      <div className="space-y-3">
        <ToggleRow
          label="广告切片过滤"
          description="剔除播放列表中的广告分片段落（按分片 URL 特征、片头插入与长片间超短中插识别，不动 DISCONTINUITY 时间轴）"
          checked={store.adFilter}
          onChange={(v) => store.updateSettings({ adFilter: v })}
        />
        <ToggleRow
          label="自动连播"
          description="单集播放结束后自动播放下一集"
          checked={store.autoplayNext}
          onChange={(v) => store.updateSettings({ autoplayNext: v })}
        />
        <ToggleRow
          label="自动跳过片段"
          description="命中片头/中段标记时跳到片段末尾，命中片尾标记时结束本集（是否连播下一集由「自动连播」决定）；关闭后三类都只显示跳过按钮（标记在播放页「跳过标记」中设置）"
          checked={store.autoSkipSegments}
          onChange={(v) => store.updateSettings({ autoSkipSegments: v })}
        />
        <ToggleRow
          label="音量增强"
          description="音量拉到 100% 仍偏小时用：经 Web Audio 增益链把输出再放大约 1.8 倍并软限幅防破音。增益与音量滑块相乘，会让所有档位的响度整体抬高，故默认关闭。跨域直连且未开启 CORS 的直播流受浏览器限制不生效（走代理或 hls.js 的源正常）"
          checked={store.volumeBoost}
          onChange={(v) => store.updateSettings({ volumeBoost: v })}
        />
        <ToggleRow
          label="底部细进度条"
          description="控制栏收起后，在画面底边常驻一条 3px 进度线，不开控件也能瞄一眼进度。关闭后鼠标移开即完全隐藏（全屏观影不留任何控件），需要看进度时把鼠标移回画面即可"
          checked={store.miniProgressBar}
          onChange={(v) => store.updateSettings({ miniProgressBar: v })}
        />
        <ToggleRow
          label="本机播放强制经服务器中转"
          description="默认关闭：本机直连（自动吃系统代理规则），局域网手机/平板/电视默认经服务器代理播放；如直连失败都会自动双向回退。仅需本机也强制经服务端拉流时开启"
          checked={store.proxyPlayback}
          onChange={(v) => store.updateSettings({ proxyPlayback: v })}
        />
        <ToggleRow
          label="离开播放页悬浮小窗继续播放"
          description="看剧时点击主页、点播或返回离开播放页，播放器会自动缩小为可拖拽悬浮小窗。默认关闭（转为小窗后自动暂停，不打扰浏览）；开启后离开播放页仍继续播放"
          checked={store.miniPlayerAutoPlay}
          onChange={(v) => store.updateSettings({ miniPlayerAutoPlay: v })}
        />
      </div>

      {markCount > 0 && (
        <div className="flex items-center justify-between gap-3 pt-3 mt-3 border-t border-line">
          <div className="min-w-0">
            <div className="text-sm text-content">跳过片段标记</div>
            <div className="text-xs text-faint">已记录 {markCount} 部；在播放页「跳过标记」中设置，可逐剧关闭</div>
          </div>
          <button className="btn-ghost btn-sm shrink-0" onClick={() => setClearMarksOpen(true)}>
            清除全部
          </button>
        </div>
      )}

      <ConfirmDialog
        open={clearMarksOpen}
        danger
        title="清除全部跳过片段？"
        message={`将删除已记录的 ${markCount} 部剧的跳过片段，之后播放不再自动跳过；可重新在播放页标记。`}
        confirmLabel="清除全部"
        onCancel={() => setClearMarksOpen(false)}
        onConfirm={() => {
          store.clearAllSkipMarks();
          setClearMarksOpen(false);
          toast('已清除全部跳过片段标记', 'success');
        }}
      />

      <VideoCachePanel />
    </section>
  );
}

/** 智能本地缓存与设备闲置预缓存管控（数据在浏览器本地 IndexedDB / CacheStorage，独立于配置导出） */
function VideoCachePanel() {
  const { toast } = useToast();
  const [settings, setSettings] = useState<CacheSettings>(() => loadCacheSettings());
  const [summary, setSummary] = useState<CacheSummary>({ segments: 0, bytes: 0, episodes: 0 });
  const [smartSummary, setSmartSummary] = useState<SmartCacheSummary>({
    entries: 0,
    bytes: 0,
    expiredEntries: 0,
    shortsFeeds: 0,
    vodDetails: 0,
  });
  const [clearing, setClearing] = useState(false);
  const [prewarming, setPrewarming] = useState(false);

  const refresh = useCallback(() => {
    void getCacheSummary().then(setSummary);
    void getSmartCacheSummary().then(setSmartSummary);
  }, []);

  useEffect(() => {
    refresh();
    return onSmartCacheChanged(refresh);
  }, [refresh]);

  const updateCacheSetting = (patch: Partial<CacheSettings>) => {
    const next = saveCacheSettings(patch);
    setSettings(next);
    void enforceQuota(next).then(() => enforceSmartCacheQuota(next)).then(refresh);
  };

  const formatBytes = (bytes: number): string => {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${bytes} B`;
  };

  const videoPct = settings.maxTotalBytes > 0 ? Math.min(100, Math.round((summary.bytes / settings.maxTotalBytes) * 100)) : 0;
  const metaPct = settings.metadataMaxBytes > 0 ? Math.min(100, Math.round((smartSummary.bytes / settings.metadataMaxBytes) * 100)) : 0;

  const evictionHints: Record<CacheEvictionPolicy, string> = {
    'pin-recent': '默认推荐：优先保护「在追历史 / 收藏」的剧集与片单，空间满时先清理久未观看的普通缓存',
    lru: '按最近一次读取时间排序，优先清理最久未访问的内容',
    lfu: '优先保留反复点看的热门片单与片段，清理打开次数最少的内容',
    fifo: '严格按写入时间先后滚动覆盖，新缓存直接顶替最早缓存',
  };

  return (
    <div className="space-y-4 pt-4 mt-4 border-t border-line">
      <SectionTitle
        title="智能缓存与闲置预热"
        hint="默认视频分片上限 2 GB（保留 7 天）、短剧与在追目录上限 64 MB（保留 6 小时），仅在本机生效"
      />

      <div className="space-y-2.5">
        <ToggleRow
          label="片段本地缓存"
          description="暂停或观看时把后续分片缓存到浏览器本地，二次播放与断网卡顿时直接命中"
          checked={settings.enabled}
          onChange={(v) => updateCacheSetting({ enabled: v })}
        />
        <ToggleRow
          label="设备闲置智能预缓存"
          description="页面空闲 3.5 秒后，后台提前缓存「在追剧集」下一集及「短剧大厅」各分类前排片单，实现点击秒开"
          checked={settings.idlePreCacheEnabled}
          onChange={(v) => updateCacheSetting({ idlePreCacheEnabled: v })}
        />
        <ToggleRow
          label="允许移动网络下闲置预缓存"
          description="默认关闭（仅 Wi-Fi / 有线宽带且未开启省流模式时执行后台预热，避免消耗手机流量）"
          checked={settings.idlePreCacheOnCellular}
          onChange={(v) => updateCacheSetting({ idlePreCacheOnCellular: v })}
        />
      </div>

      <div className="space-y-2 pt-2 border-t border-line/60">
        <SelectRow
          label="视频分片缓存上限"
          value={String(settings.maxTotalBytes)}
          description="默认 2 GB；达到上限后按下方淘汰策略自动释放最早/冷门片段"
          onChange={(v) => updateCacheSetting({ maxTotalBytes: Number(v) })}
          options={[
            { value: String(512 * 1024 * 1024), label: '512 MB', hint: '轻量手机推荐' },
            { value: String(1024 ** 3), label: '1 GB', hint: '均衡空间' },
            { value: String(2 * 1024 ** 3), label: '2 GB（默认）', hint: '推荐值' },
            { value: String(4 * 1024 ** 3), label: '4 GB', hint: '桌面 / 平板追剧' },
            { value: String(8 * 1024 ** 3), label: '8 GB', hint: '超大离线缓冲' },
          ]}
        />
        <SelectRow
          label="短剧与片单预缓存上限"
          value={String(settings.metadataMaxBytes)}
          description="存放短剧分类列表与在追剧详情（默认 64 MB，已足够保存数万条索引秒开）"
          onChange={(v) => updateCacheSetting({ metadataMaxBytes: Number(v) })}
          options={[
            { value: String(16 * 1024 * 1024), label: '16 MB' },
            { value: String(32 * 1024 * 1024), label: '32 MB' },
            { value: String(64 * 1024 * 1024), label: '64 MB（默认）' },
            { value: String(128 * 1024 * 1024), label: '128 MB' },
          ]}
        />
        <SelectRow
          label="每类短剧提前预热视频数"
          value={String(settings.shortsPreloadCount)}
          description="闲置时提前拉取每个短剧分类前 N 部首集片头，点击即刻播放"
          onChange={(v) => updateCacheSetting({ shortsPreloadCount: Number(v) })}
          options={[
            { value: '0', label: '仅缓存列表（不预热视频）' },
            { value: '3', label: '每分类前 3 部' },
            { value: '6', label: '每分类前 6 部（默认）' },
            { value: '10', label: '每分类前 10 部' },
          ]}
        />
        <SelectRow
          label="失效时间：片单与短剧缓存"
          value={String(settings.metadataTtlMs)}
          description="到期后仍先秒开旧缓存，并在后台静默拉取最新片源替换"
          onChange={(v) => updateCacheSetting({ metadataTtlMs: Number(v) })}
          options={[
            { value: String(60 * 60 * 1000), label: '1 小时（高频追新）' },
            { value: String(6 * 60 * 60 * 1000), label: '6 小时（默认）' },
            { value: String(12 * 60 * 60 * 1000), label: '12 小时' },
            { value: String(24 * 60 * 60 * 1000), label: '24 小时' },
          ]}
        />
        <SelectRow
          label="失效时间：视频分片保留期"
          value={String(settings.videoTtlDays)}
          description="超过保留期未使用的本地分片将在闲置时自动失效淘汰"
          onChange={(v) => updateCacheSetting({ videoTtlDays: Number(v) })}
          options={[
            { value: '3', label: '3 天' },
            { value: '7', label: '7 天（默认）' },
            { value: '14', label: '14 天' },
            { value: '30', label: '30 天' },
            { value: '0', label: '不限期（仅按上限淘汰）' },
          ]}
        />
        <SelectRow
          label="缓存空间淘汰策略"
          value={settings.evictionPolicy}
          description={evictionHints[settings.evictionPolicy]}
          onChange={(v) => updateCacheSetting({ evictionPolicy: v as CacheEvictionPolicy })}
          options={[
            { value: 'pin-recent', label: '智能追剧优先（PIN + LRU，默认）' },
            { value: 'lru', label: '最近最少使用（LRU）' },
            { value: 'lfu', label: '最不常用淘汰（LFU）' },
            { value: 'fifo', label: '先进先出（FIFO）' },
          ]}
        />
      </div>

      {/* 实时占用进度条与管控按钮 */}
      <div className="rounded-xl border border-line bg-surface/50 p-3 space-y-2.5 text-xs">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-muted">
            <span>视频分片缓存：{summary.segments} 片 · {summary.episodes} 集</span>
            <span className="tabular-nums font-medium text-content">
              {formatBytes(summary.bytes)} / {formatBytes(settings.maxTotalBytes)} ({videoPct}%)
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-chip overflow-hidden">
            <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${videoPct}%` }} />
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-muted">
            <span>
              短剧与在追预缓存：{smartSummary.entries} 项
              {smartSummary.expiredEntries > 0 ? `（含 ${smartSummary.expiredEntries} 项待淘汰）` : ''}
            </span>
            <span className="tabular-nums font-medium text-content">
              {formatBytes(smartSummary.bytes)} / {formatBytes(settings.metadataMaxBytes)} ({metaPct}%)
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-chip overflow-hidden">
            <div className="h-full bg-emerald-500 transition-[width] duration-300" style={{ width: `${metaPct}%` }} />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={prewarming || !settings.enabled}
            onClick={async () => {
              setPrewarming(true);
              try {
                const res = await runFullSmartPrewarmPass();
                refresh();
                toast(`预热完成：在追剧 ${res.watching} 部 · 短剧片单 ${res.shorts} 条`, 'success');
              } catch {
                toast('部分预热失败，请检查网络连接', 'warning');
              } finally {
                setPrewarming(false);
              }
            }}
            className="btn-ghost btn-sm text-xs border border-accent/40 text-accent hover:bg-accent/15 disabled:opacity-50"
          >
            {prewarming ? '正在预热…' : '⚡ 立即预热短剧/在追'}
          </button>
          <button
            type="button"
            disabled={clearing || (summary.segments === 0 && smartSummary.entries === 0)}
            onClick={async () => {
              setClearing(true);
              const r = await clearExpiredAllCaches();
              refresh();
              setClearing(false);
              toast(`已淘汰过期项：索引 ${r.smartRemoved} 条 · 视频分片 ${r.segmentRemoved} 片`, 'success');
            }}
            className="btn-ghost btn-sm text-xs disabled:opacity-50"
          >
            清理过期
          </button>
          <button
            type="button"
            disabled={clearing || (summary.segments === 0 && smartSummary.entries === 0)}
            onClick={async () => {
              setClearing(true);
              await Promise.all([clearVideoCache(), clearAllSmartCache()]);
              refresh();
              setClearing(false);
              toast('已清空全部本地视频与预缓存', 'success');
            }}
            className="px-2.5 py-1 rounded-md bg-chip text-danger hover:bg-danger/15 transition-colors disabled:opacity-50"
          >
            清空全部
          </button>
        </div>
      </div>
    </div>
  );
}

function ImagePanel() {
  const store = useAppFields(
    'coverAspect',
    'imageProxyMode',
    'updateSettings',
  );
  const mode = store.imageProxyMode;
  const description: Record<'direct' | 'proxy' | 'custom', string> = {
    direct: '原站直连；豆瓣封面自动换公共镜像，仍失败回退内置代理。最省服务器流量',
    proxy: '封面优先经本站服务器转发并伪装来源，失败自动回退公共镜像/直连。最稳定，消耗服务器流量',
    custom: '使用你填写的模板转发封面图',
  };
  return (
    <section>
      <SectionTitle title="封面图加载" />
      <div className="space-y-2">
        <SelectRow
          label="加载方式"
          value={mode}
          description={description[mode]}
          onChange={(v) => store.updateSettings({ imageProxyMode: v as 'direct' | 'proxy' | 'custom' })}
          options={[
            { value: 'direct', label: '直连优先', hint: '最省服务器流量' },
            { value: 'proxy', label: '内置代理', hint: '最稳定' },
            { value: 'custom', label: '自定义', hint: '自建转发模板' },
          ]}
        />
        {mode === 'custom' && <CustomProxyInput />}
        <ToggleRow
          label="封面按原图比例显示（不裁切）"
          description="开启后横版/竖版封面按各自原始宽高比完整展示，不裁切左右或上下画面（#942）"
          checked={store.coverAspect === 'original'}
          onChange={(v) => store.updateSettings({ coverAspect: v ? 'original' : 'poster' })}
        />
      </div>
    </section>
  );
}

/**
 * 自定义代理模板输入：本地即时回显 + 300ms 防抖写 store。
 * 直接每次按键写 store 会让全站封面 URL 重算并触发一轮图片重载（模板输入时缩略图持续闪烁）。
 */
function CustomProxyInput() {
  const value = useAppStore((s) => s.customImageProxy);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [draft, setDraft] = useState(value);

  // 外部值变化（如导入配置）时同步回显
  useEffect(() => setDraft(value), [value]);

  useEffect(() => {
    if (draft === value) return;
    const timer = setTimeout(() => updateSettings({ customImageProxy: draft }), 300);
    return () => clearTimeout(timer);
  }, [draft, value, updateSettings]);

  return (
    <input
      className="input w-full"
      aria-label="自定义代理模板"
      placeholder="代理模板，如 https://p.example.com/?url={url}"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}

function HomePanel() {
  const store = useAppFields(
    'adultSourcesEnabled',
    'doubanEnabled',
    'recommendSource',
    'tvMode',
    'updateSettings',
    'yellowFilter',
  );
  return (
    <section>
      <SectionTitle title="首页与内容过滤" />
      <div className="space-y-3">
        <ToggleRow
          label="开启成人源"
          description="关闭后成人源不参与搜索，且搜索筛选栏隐藏成人源过滤项"
          checked={store.adultSourcesEnabled}
          onChange={(v) => store.updateSettings({ adultSourcesEnabled: v })}
        />
        <ToggleRow
          label="成人内容过滤"
          description="过滤“伦理片”等成人内容；开启时搜索默认不看且隐藏成人源筛选栏，关闭后恢复显示"
          checked={store.yellowFilter}
          onChange={(v) => store.updateSettings({ yellowFilter: v })}
        />
        <ToggleRow
          label="首页推荐"
          description="在首页展示推荐内容"
          checked={store.doubanEnabled}
          onChange={(v) => store.updateSettings({ doubanEnabled: v })}
        />
        <SelectRow
          label="电视遥控模式 (TV)"
          value={store.tvMode}
          onChange={(v) => store.updateSettings({ tvMode: v as 'auto' | 'on' | 'off' })}
          options={[
            { value: 'auto', label: '自动识别', hint: 'Android TV 自动开启大屏遥控界面' },
            { value: 'on', label: '始终开启', hint: '适合电视盒子、MuMu 模拟器或客厅大屏' },
            { value: 'off', label: '关闭', hint: '使用标准桌面/触屏界面' },
          ]}
        />
        <SelectRow
          label="推荐数据源"
          value={store.recommendSource}
          onChange={(v) => store.updateSettings({ recommendSource: v as 'douban' | 'bangumi' | 'hot-list' })}
          options={[
            { value: 'douban', label: '豆瓣', hint: '热门电影与剧集' },
            { value: 'bangumi', label: 'Bangumi', hint: '每日新番放送（免 key）' },
            { value: 'hot-list', label: '影视榜单', hint: '豆瓣周榜 / 百度热播' },
          ]}
        />
        <DoubanCategoryEditor />
      </div>
    </section>
  );
}

/** 自定义栏目的电影/剧集选择：与设置面板其他下拉共用同一套自定义组件 */
const DOUBAN_TYPE_OPTIONS: DropdownOption[] = [
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
];

/**
 * 自定义豆瓣推荐栏目：栏目名 + 电影/剧集 + 豆瓣标签，按列表顺序在首页展示。
 * 留空即沿用内置分类；编辑时允许暂存的空名称/空标签，首页侧会忽略未填完的条目。
 */
function DoubanCategoryEditor() {
  const categories = useAppStore((s) => s.doubanCategories);
  const updateSettings = useAppStore((s) => s.updateSettings);

  const replace = (next: DoubanCategory[]) => updateSettings({ doubanCategories: next });
  const patchAt = (index: number, patch: Partial<DoubanCategory>) =>
    replace(categories.map((c, i) => (i === index ? { ...c, ...patch } : c)));

  const add = () => {
    if (categories.length >= MAX_DOUBAN_CATEGORIES) return;
    replace([
      ...categories,
      {
        id: `cat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: '新栏目',
        type: 'movie',
        tag: '热门',
      },
    ]);
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= categories.length) return;
    const next = [...categories];
    [next[index], next[target]] = [next[target], next[index]];
    replace(next);
  };

  return (
    <div className="rounded-xl border border-line bg-card/50 p-2.5 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-content">自定义推荐栏目</p>
          <p className="text-[11px] text-faint mt-0.5">留空则使用内置分类；需把上方「推荐数据源」设为豆瓣才生效</p>
        </div>
        <button
          type="button"
          className="btn-ghost btn-sm shrink-0 disabled:opacity-40"
          onClick={add}
          disabled={categories.length >= MAX_DOUBAN_CATEGORIES}
        >
          添加
        </button>
      </div>

      {categories.length === 0 ? (
        <p className="text-[11px] text-faint">当前使用内置分类（热门 / 华语 / 韩国 / 美剧 …）</p>
      ) : (
        <div className="space-y-1.5">
          {categories.map((c, i) => (
            <div key={c.id} className="flex items-center gap-1 rounded-lg bg-surface/60 p-1">
              <input
                className="input !py-1 !px-2 !rounded-lg text-xs w-20 shrink-0"
                aria-label={`栏目 ${i + 1} 名称`}
                placeholder="栏目名"
                maxLength={DOUBAN_NAME_MAX_LENGTH}
                value={c.name}
                onChange={(e) => patchAt(i, { name: e.target.value })}
              />
              <Dropdown
                value={c.type}
                onChange={(v) => patchAt(i, { type: v === 'tv' ? 'tv' : 'movie' })}
                options={DOUBAN_TYPE_OPTIONS}
                ariaLabel={`栏目 ${i + 1} 类型`}
                className="w-16 shrink-0 [&>button]:!py-1 [&>button]:!px-1.5 [&>button]:!text-xs [&>button]:!rounded-lg"
              />
              <input
                className="input !py-1 !px-2 !rounded-lg text-xs flex-1 min-w-0"
                aria-label={`栏目 ${i + 1} 豆瓣标签`}
                placeholder="豆瓣标签，如 悬疑"
                maxLength={DOUBAN_TAG_MAX_LENGTH}
                value={c.tag}
                onChange={(e) => patchAt(i, { tag: e.target.value })}
              />
              <button
                type="button"
                className="shrink-0 rounded-md px-1.5 py-1 text-xs text-muted transition-colors hover:bg-hover hover:text-content disabled:opacity-30"
                aria-label={`栏目 ${i + 1} 上移`}
                onClick={() => move(i, -1)}
                disabled={i === 0}
              >
                ↑
              </button>
              <button
                type="button"
                className="shrink-0 rounded-md px-1.5 py-1 text-xs text-muted transition-colors hover:bg-hover hover:text-content disabled:opacity-30"
                aria-label={`栏目 ${i + 1} 下移`}
                onClick={() => move(i, 1)}
                disabled={i === categories.length - 1}
              >
                ↓
              </button>
              <button
                type="button"
                className="shrink-0 rounded-md px-1.5 py-1 text-xs text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                aria-label={`删除栏目 ${i + 1}`}
                onClick={() => replace(categories.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {categories.length > 0 && (
        <button
          type="button"
          className="text-[11px] text-muted hover:text-content"
          onClick={() => replace([])}
        >
          清空并恢复内置分类
        </button>
      )}
    </div>
  );
}

// —— 数据面板 ——

/**
 * 自动刷新周期选项。值统一用字符串（Dropdown 的 value 是 string），
 * `off` = 纯手动，保持这个功能对存量用户的默认无感。
 */
const REFRESH_OPTIONS: DropdownOption[] = [
  { value: 'off', label: '手动', hint: '只在点 ⟳ 时同步' },
  { value: '1', label: '每天', hint: '打开站点时检查' },
  { value: '3', label: '每 3 天' },
  { value: '7', label: '每 7 天' },
  { value: '14', label: '每 14 天' },
  { value: '30', label: '每 30 天' },
];

/**
 * 数据源订阅 / 分享：
 * - 订阅：填入远程订阅地址（LibreTV-SourceList JSON、TVBOX 配置 JSON 或接口目录 JSON，
 *   由服务端自动识别），一次拉取点播源与直播源，可随时重新同步；
 * - 自动刷新：每个订阅可单独设周期（默认手动），到期才在打开站点时静默同步；
 * - 分享：「导出数据源」输出 LibreTV 订阅 JSON（全量），「导出 TVBox」输出 TVBox 配置 JSON（已勾选启用的源）。
 */
function SourceSubscriptions() {
  const store = useAppFields(
    'customAPIs',
    'envSources',
    'liveEnvSources',
    'liveSelectedUrls',
    'liveSubscriptions',
    'selectedKeys',
    'setSubscriptionEnabled',
    'setSubscriptionRefreshDays',
    'sourceHealth',
    'subscriptions',
  );
  const { toast } = useToast();
  const [subUrl, setSubUrl] = useState('');
  // 每个订阅独立的同步状态，允许多个订阅并行同步（此前单值状态会串台）
  const [syncing, setSyncing] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const sync = async (url: string) => {
    setSyncing((prev) => new Set(prev).add(url));
    try {
      const { vodCount, liveCount, stats } = await syncSourceSubscription(url);
      // 如实说明跳过/截断情况，避免用户疑惑「配置里站点很多，为何只导入了个位数」
      const detail = describeParseStats(stats, { includeSamples: false });
      const formatLabel =
        stats?.format === 'tvbox'
          ? '（TVBOX 配置）'
          : stats?.format === 'source-catalog'
            ? '（接口源列表）'
            : '';
      toast(`已同步 ${vodCount} 个点播源、${liveCount} 个直播源${formatLabel}${detail ? `；${detail}` : ''}`, 'success');
      setSubUrl('');
    } catch (err) {
      toast(err instanceof Error ? err.message : '订阅同步失败', 'error');
    } finally {
      setSyncing((prev) => {
        const next = new Set(prev);
        next.delete(url);
        return next;
      });
    }
  };

  const addAndSync = () => {
    const url = subUrl.trim();
    if (!validateSourceUrl(url)) {
      toast('订阅地址需以 http:// 或 https:// 开头', 'warning');
      return;
    }
    void sync(url);
  };

  // 发布状态：进行中 + 上一次的发布结果（链接、粘贴板来源与条数）
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<{
    url: string;
    provider: string;
    sources: number;
    liveSources: number;
  } | null>(null);

  const isProtectedSubUrl = (u: string) => /\/lumina-sources\.json(?:$|\?)/i.test(u);
  const protectedVodPrefixes = store.subscriptions
    .map((s) => s.url)
    .filter(isProtectedSubUrl)
    .map((u) => subKeyPrefix(u));
  const isVodProtected = (s: SourceConfig) =>
    Boolean(s.isProtected) || protectedVodPrefixes.some((p) => keyBelongsToSubscription(s.key, p));
  const isLiveProtected = (s: { isProtected?: boolean; fromSubscriptions?: string[] }) =>
    Boolean(s.isProtected) || Boolean(s.fromSubscriptions?.some(isProtectedSubUrl));

  /**
   * 当前「已勾选启用」的可导出源：排除未勾选、自动停用、所属订阅停用，
   * 以及加密官方同步源（防止明文导出/发布导致源库被窃取）。
   */
  const enabledShareSources = () => {
    const seen = new Set<string>();
    const sources = store.selectedKeys
      .map((key) => resolveSource(store, key))
      .filter(
        (s): s is SourceConfig =>
          !!s &&
          !isVodProtected(s) &&
          validateSourceUrl(s.url) &&
          !isSourceDisabled(store, s.key) &&
          !isInDisabledSubscription(store, s.key)
      )
      .filter((s) => {
        const key = s.url.replace(/\/+$/, '');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map(({ name, url }) => ({ name, url }));

    const liveSeen = new Set<string>();
    const liveSources = allLiveSources(store)
      .filter((s) => store.liveSelectedUrls.includes(s.url))
      .filter((s) => {
        const subItem = store.liveSubscriptions.find((ls) => ls.url === s.url);
        return !isLiveProtected(subItem ?? s);
      })
      .filter((s) => {
        if (liveSeen.has(s.url)) return false;
        liveSeen.add(s.url);
        return true;
      })
      .map(({ name, url, epg }) => ({ name: name || hostnameOf(url), url, epg }));

    return { sources, liveSources };
  };

  const publish = async () => {
    const { sources, liveSources } = enabledShareSources();
    if (sources.length === 0 && liveSources.length === 0) {
      toast('加密同步源已受保护，仅支持发布你自行添加的源（当前无可发布源）', 'warning');
      return;
    }

    setPublishing(true);
    try {
      const result = await api.publishSourceList({ name: 'LibreTV-SourceList', sources, liveSources });
      setPublished(result);
      toast(`已发布 ${result.sources} 个点播源、${result.liveSources} 个直播源到 ${result.provider}`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : '发布失败', 'error');
    } finally {
      setPublishing(false);
    }
  };

  const copyPublished = () => {
    if (!published) return;
    copyToClipboard(published.url).then((ok) =>
      ok ? toast('订阅链接已复制', 'success') : toast('复制失败，请手动选中复制', 'warning'),
    );
  };

  const exportSources = () => {
    const all = [...store.envSources, ...store.customAPIs].filter((s) => !isVodProtected(s));
    const seen = new Set<string>();
    const sources = all
      .filter((s) => {
        const u = s.url.replace(/\/+$/, '');
        if (seen.has(u)) return false;
        seen.add(u);
        return true;
      })
      .map(({ name, url, detail, isAdult }) => ({ name, url, detail, isAdult }));

    // 直播源：仅导出用户自建或公开第三方源，屏蔽加密同步源
    const liveSeen = new Set<string>();
    const liveSources = [...store.liveEnvSources, ...store.liveSubscriptions]
      .filter((s) => !isLiveProtected(s))
      .filter((s) => {
        if (liveSeen.has(s.url)) return false;
        liveSeen.add(s.url);
        return true;
      })
      .map(({ name, url, epg }) => ({ name: name || hostnameOf(url), url, epg }));

    if (sources.length === 0 && liveSources.length === 0) {
      toast('内置加密同步源已锁定防泄露；请先手动添加自定义源后再导出', 'warning');
      return;
    }

    const payload = { name: 'LuminaTV-SourceList', version: 2, exportedAt: Date.now(), sources, liveSources };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LuminaTV-SourceList_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`已导出 ${sources.length} 个自建点播源、${liveSources.length} 个自建直播源（加密同步源已受保护跳过）`, 'success');
  };

  /** 把用户自建已勾选源导出为 TVBox 配置 JSON（加密同步源受保护，不参与明文导出）。 */
  const exportTvbox = () => {
    const { sources, liveSources } = enabledShareSources();
    if (sources.length === 0 && liveSources.length === 0) {
      toast('加密同步源已受保护防泄露，仅支持导出你自行添加的源', 'warning');
      return;
    }

    const config = buildTvboxConfig({ sources, liveSources });
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LuminaTV-TVBox_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`已导出 ${config.sites.length} 个自建点播源、${config.lives.length} 个自建直播源为 TVBox 订阅`, 'success');
  };

  const deleteImpact = (url: string) => {
    const prefix = subKeyPrefix(url);
    return {
      vod: store.customAPIs.filter((a) => keyBelongsToSubscription(a.key, prefix)).length,
      live: store.liveSubscriptions.filter((s) => s.fromSubscriptions.includes(url)).length,
    };
  };

  return (
    <section>
      <SectionTitle
        title="数据源订阅 / 分享"
        extra={
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              className="btn-ghost btn-sm"
              onClick={exportSources}
              disabled={
                store.customAPIs.length + store.envSources.length + store.liveSubscriptions.length + store.liveEnvSources.length ===
                0
              }
            >
              导出数据源
            </button>
            <button
              className="btn-ghost btn-sm"
              onClick={exportTvbox}
              disabled={store.selectedKeys.length === 0 && store.liveSelectedUrls.length === 0}
              title="把当前已勾选启用的源导出为 TVBox 订阅 JSON（点播 type=1，直播 type=0）"
            >
              导出 TVBox
            </button>
            <button
              className="btn-ghost btn-sm"
              onClick={() => void publish()}
              disabled={publishing}
              title="把当前已勾选启用的源上传到公开粘贴板，生成可直接订阅的链接"
            >
              {publishing ? '发布中…' : '发布为链接'}
            </button>
          </div>
        }
      />

      {/* 发布结果：链接公开可读、粘贴板也可能随时清理，这些风险直接写在这里而不是只在 toast 里闪一下 */}
      {published && (
        <div className="mb-3 rounded-lg border border-line bg-chip/60 p-2.5">
          <div className="flex items-center gap-1.5">
            <input
              readOnly
              value={published.url}
              className="input flex-1 min-w-0 !py-1.5 text-xs"
              aria-label="已发布的订阅地址"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button className="btn-ghost btn-sm shrink-0" onClick={copyPublished}>
              复制
            </button>
            <button
              className="btn-ghost btn-sm shrink-0"
              onClick={() => {
                setSubUrl(published.url);
                void sync(published.url);
              }}
            >
              直接订阅
            </button>
          </div>
          <p className="mt-1.5 text-xs text-faint leading-relaxed">
            已发布到 {published.provider}（{published.sources} 个点播源、{published.liveSources} 个直播源）。
            链接内容公开可读，粘贴板也可能随时清理——长期使用建议自行托管。
          </p>
        </div>
      )}

      <div className="flex gap-2 mb-2">
        <input
          className="input flex-1 min-w-0"
          placeholder="订阅地址（LibreTV 源列表或 TVBOX 配置的 JSON URL）"
          value={subUrl}
          onChange={(e) => setSubUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') addAndSync();
          }}
        />
        <button
          className="btn-primary btn-sm shrink-0"
          disabled={!subUrl.trim() || syncing.size > 0}
          onClick={addAndSync}
        >
          {syncing.size > 0 ? '同步中…' : '订阅'}
        </button>
      </div>
      {store.subscriptions.length === 0 ? (
        <p className="text-xs text-faint">
          一份订阅可同时下发点播源与直播源，支持 LibreTV 源列表与 TVBOX 配置（仅导入可直接使用的接口，Spider 类站点自动跳过）；
          「导出数据源」生成 LibreTV 订阅 JSON；「导出 TVBox」生成 TVBox 可直接使用的订阅 JSON。
        </p>
      ) : (
        <ul className="space-y-2">
          {store.subscriptions.map((sub) => {
            const vodCount = store.customAPIs.filter((a) => keyBelongsToSubscription(a.key, subKeyPrefix(sub.url))).length;
            const liveCount = store.liveSubscriptions.filter((s) => s.fromSubscriptions.includes(sub.url)).length;
            const isSyncing = syncing.has(sub.url);
            // 自动刷新状态：暂停（连续失败触顶）> 距下次刷新 > 未设周期不提示
            const paused = Boolean(
              sub.refreshDays && (sub.failStreak ?? 0) >= AUTO_REFRESH_MAX_FAIL_STREAK
            );
            const nextAt =
              sub.refreshDays && sub.lastSync ? sub.lastSync + sub.refreshDays * 86_400_000 : undefined;
            const remainingMs = nextAt ? nextAt - Date.now() : 0;
            return (
              <li
                key={sub.url}
                className={cn(
                  'bg-card rounded-lg p-3 transition-colors hover:bg-hover/50',
                  // 与源列表的「未勾选」用同一套停用观感：淡显 + 徽章说明
                  sub.enabled === false && 'opacity-70'
                )}
              >
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-content truncate">{sub.name || hostnameOf(sub.url)}</div>
                    <div className="text-xs text-faint truncate">
                      {sub.url}
                      {sub.lastSync && ` · 同步于 ${formatRelativeTime(sub.lastSync)}`}
                    </div>
                    <div className="mt-1 flex items-center gap-1 flex-wrap">
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-accent/10 text-accent">点播 {vodCount}</span>
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-accent/10 text-accent">直播 {liveCount}</span>
                      {sub.enabled === false && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-warning/15 text-warning">已停用</span>
                      )}
                      {sub.lastStatus === 'error' ? (
                        <span
                          className="text-[11px] px-1.5 py-0.5 rounded bg-danger/15 text-danger"
                          title={sub.lastError}
                        >
                          上次同步失败
                        </span>
                      ) : sub.lastStatus === 'ok' && sub.lastCounts ? (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-success/15 text-success">
                          上次导入 {sub.lastCounts.vod} 点播 / {sub.lastCounts.live} 直播
                        </span>
                      ) : null}
                    </div>
                    {sub.lastStatus === 'error' && sub.lastError && (
                      <p className="text-xs text-danger mt-1 break-all">{sub.lastError}</p>
                    )}
                    {/* 自动刷新：默认「手动」，显式设了周期才会在打开站点时静默刷新 */}
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-xs text-faint">
                      <Icon name="clock" className="w-3 h-3 shrink-0" />
                      <span>自动刷新</span>
                      <Dropdown
                        value={sub.refreshDays ? String(sub.refreshDays) : 'off'}
                        onChange={(v) =>
                          store.setSubscriptionRefreshDays(sub.url, v === 'off' ? undefined : Number(v))
                        }
                        options={REFRESH_OPTIONS}
                        ariaLabel="自动刷新周期"
                        className="[&>button]:!py-0.5 [&>button]:!pl-2 [&>button]:!pr-1.5 [&>button]:text-xs"
                      />
                      {paused ? (
                        <span className="text-warning">
                          已暂停：连续失败 {sub.failStreak} 次，手动同步成功即恢复
                        </span>
                      ) : remainingMs > 0 ? (
                        <span>约 {Math.max(1, Math.ceil(remainingMs / 86_400_000))} 天后刷新</span>
                      ) : sub.refreshDays ? (
                        <span>下次打开站点时刷新</span>
                      ) : null}
                    </div>
                  </div>
                  <Switch
                    checked={sub.enabled !== false}
                    onChange={(v) => store.setSubscriptionEnabled(sub.url, v)}
                    label={sub.enabled === false ? '启用该订阅' : '停用该订阅'}
                    title={
                      sub.enabled === false
                        ? '当前已停用（其源不参与搜索），点击启用'
                        : '停用后该订阅下的源暂不参与搜索；已导入的数据与各源勾选状态都保留'
                    }
                  />
                  <button
                    className="rounded-md p-2 shrink-0 text-muted transition-colors hover:bg-hover hover:text-accent disabled:opacity-40"
                    disabled={isSyncing}
                    onClick={() => sync(sub.url)}
                    aria-label="重新同步"
                    title="重新同步（以远端列表为准，整体替换该订阅名下的点播源与直播源）"
                  >
                    {isSyncing ? (
                      <Spinner size="sm" />
                    ) : (
                      <Icon name="refresh" className="w-4 h-4" />
                    )}
                  </button>
                  <button
                    className="rounded-md p-2 shrink-0 text-muted transition-colors hover:bg-hover hover:text-danger"
                    onClick={() => setPendingDelete(sub.url)}
                    aria-label="删除订阅"
                    title="删除订阅及其导入的点播源与直播源（保留收藏的频道）"
                  >
                    <Icon name="trash" className="w-4 h-4" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* 重操作：删除订阅会级联移除其导入的源，先确认并说明影响面 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title="删除该订阅？"
        message={
          pendingDelete
            ? (() => {
                const impact = deleteImpact(pendingDelete);
                const parts: string[] = [];
                if (impact.vod > 0) parts.push(`${impact.vod} 个点播源`);
                if (impact.live > 0) parts.push(`${impact.live} 个直播源`);
                return parts.length > 0
                  ? `将同时删除该订阅导入的 ${parts.join(' 与 ')}；你收藏的频道会保留。`
                  : '该订阅当前未导入任何源，删除后不影响其他数据。';
              })()
            : undefined
        }
        confirmLabel="删除订阅"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const url = pendingDelete;
          if (url) useAppStore.getState().removeSubscription(url);
          setPendingDelete(null);
          toast('订阅已删除', 'success');
        }}
      />
    </section>
  );
}

/** 配置导入导出（导出受登录门控；导入前先解析预览再确认，避免误覆盖） */
function ConfigIoPanel() {
  const { toast } = useToast();
  const { verified, openLogin } = useAuth();
  const [pending, setPending] = useState<{ file: File; summary: string } | null>(null);

  const doExport = async () => {
    if (verified === false) {
      openLogin();
      return;
    }
    try {
      const json = await exportConfig();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `LibreTV-Settings_${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('配置已导出', 'success');
    } catch {
      toast('导出失败', 'error');
    }
  };

  const pickImport = async (file: File) => {
    try {
      const summary = summarizeConfig(await file.text());
      setPending({ file, summary });
    } catch (err) {
      toast(err instanceof Error ? err.message : '导入失败', 'error');
    }
  };

  const confirmImport = async () => {
    if (!pending) return;
    try {
      await importConfig(await pending.file.text());
      setPending(null);
      toast('配置导入成功，即将刷新页面', 'success');
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      toast(err instanceof Error ? err.message : '导入失败', 'error');
    }
  };

  return (
    <section>
      <SectionTitle title="配置导入导出" hint="导出/导入包含数据源、订阅与偏好设置的整机配置" />
      <div className="flex gap-2">
        <button className="btn-ghost flex-1 text-xs" onClick={doExport}>
          导出配置
        </button>
        <label className="btn-ghost flex-1 text-xs cursor-pointer">
          导入配置
          <input
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void pickImport(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {/* 重操作：导入会覆盖全部配置，先确认并展示将导入的内容概要 */}
      <ConfirmDialog
        open={pending !== null}
        danger
        title="导入配置并覆盖当前数据？"
        message={pending ? `${pending.summary}。导入后将立即刷新页面，当前设备上的配置与观看历史会被覆盖。` : undefined}
        confirmLabel="导入并覆盖"
        onCancel={() => setPending(null)}
        onConfirm={confirmImport}
      />
    </section>
  );
}

/** 解析配置文件概要（宽松，仅用于导入前预览） */
function summarizeConfig(text: string): string {
  let cfg: { name?: string; data?: Record<string, unknown> };
  try {
    cfg = JSON.parse(text) as { name?: string; data?: Record<string, unknown> };
  } catch {
    throw new Error('文件不是合法的 JSON');
  }
  if (cfg.name !== 'LibreTV-Settings') throw new Error('不是 LibreTV 的配置文件');

  const parts: string[] = [];
  const settingsRaw = cfg.data?.[PERSIST_KEY];
  if (typeof settingsRaw === 'string') {
    try {
      const state = (JSON.parse(settingsRaw) as { state?: Record<string, unknown> }).state ?? {};
      const vod = Array.isArray(state.customAPIs) ? state.customAPIs.length : 0;
      const live = Array.isArray(state.liveSubscriptions) ? state.liveSubscriptions.length : 0;
      const subs = Array.isArray(state.subscriptions) ? state.subscriptions.length : 0;
      parts.push(`${vod} 个点播源`, `${live} 个直播源`, `${subs} 个订阅`);
    } catch {
      /* 设置片段损坏时忽略该部分统计 */
    }
  }
  const historyRaw = cfg.data?.['viewingHistory'];
  if (typeof historyRaw === 'string') {
    try {
      const h = JSON.parse(historyRaw);
      if (Array.isArray(h)) parts.push(`${h.length} 条观看历史`);
    } catch {
      /* 忽略 */
    }
  }
  return parts.length > 0 ? `该文件包含 ${parts.join('、')}` : '该文件未包含可导入的数据';
}

function SourceForm({
  visible,
  initial,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  initial?: { key: string; name: string; url: string; detail?: string; isAdult?: boolean };
  onCancel: () => void;
  onSubmit: (data: { name: string; url: string; detail?: string; isAdult?: boolean }) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [detail, setDetail] = useState(initial?.detail ?? '');
  const [isAdult, setIsAdult] = useState(initial?.isAdult ?? false);
  const { toast } = useToast();

  useEffect(() => {
    if (visible) {
      setName(initial?.name ?? '');
      setUrl(initial?.url ?? '');
      setDetail(initial?.detail ?? '');
      setIsAdult(initial?.isAdult ?? false);
    }
  }, [visible, initial]);

  if (!visible) return null;

  const submit = () => {
    const n = name.trim();
    const u = url.trim().replace(/\/+$/, '');
    if (!n || !u) {
      toast('请输入 API 名称和链接', 'warning');
      return;
    }
    if (!validateSourceUrl(u)) {
      toast('API 链接需以 http:// 或 https:// 开头', 'warning');
      return;
    }
    onSubmit({ name: n, url: u, detail: detail.trim() || undefined, isAdult });
  };

  return (
    <div className="space-y-2 border border-line rounded-lg p-3 bg-chip mb-2">
    <input
      className="input w-full"
      aria-label="点播源名称"
      placeholder="名称"
      value={name}
      onChange={(e) => setName(e.target.value)}
    />
    <input
      className="input w-full"
      aria-label="API 地址"
      placeholder="API 地址，如 https://example.com/api.php/provide/vod"
      value={url}
      onChange={(e) => setUrl(e.target.value)}
    />
    <input
      className="input w-full"
      aria-label="详情页地址（可选）"
      placeholder="详情页地址（可选），如 https://example.com"
      value={detail}
      onChange={(e) => setDetail(e.target.value)}
    />
      <label className="flex items-center gap-2 text-xs text-muted">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 accent-pink-500"
          checked={isAdult}
          onChange={(e) => setIsAdult(e.target.checked)}
        />
        标记为成人内容源（受成人过滤控制）
      </label>
      <div className="flex gap-2 justify-end">
        <button className="btn-ghost btn-sm" onClick={onCancel}>
          取消
        </button>
        <button className="btn-primary btn-sm" onClick={submit}>
          {initial ? '更新' : '添加'}
        </button>
      </div>
    </div>
  );
}
