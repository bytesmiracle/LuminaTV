'use client';

import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { UpdaterStatus } from '@/lib/auto-updater';
import { cn } from '@/lib/utils';
import { Icon } from './icon';

function formatMB(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isIdleForBackgroundDownload(): boolean {
  if (typeof document === 'undefined') return true;
  // 若页面上有视频正在播放，视为忙时，先不抢占播放带宽，等暂停/切回首页再自动下载
  const videos = document.querySelectorAll('video');
  for (const v of Array.from(videos)) {
    if (!v.paused && !v.ended && v.readyState >= 2) {
      return false;
    }
  }
  return true;
}

const PERIODIC_CHECK_MS = 2 * 60 * 60 * 1000;

/**
 * 首页顶部自动更新胶囊 + 后台闲时下载 + 下载完成右下角轻提示 + 一键重启更新弹窗：
 * - 无新版本时完全隐身（不占任何空间）；
 * - 启动 12 秒后静默检查，并每 2 小时自动复检；
 * - 若当前正在看片则暂缓下载，待闲时自动在后台静默预下载（含国内镜像自动回退）；
 * - 预下载完成后在顶栏点亮按钮，并在右下角弹出一次轻提示，点击即可一键替换并重启生效。
 */
export function HeaderUpdatePill() {
  const [status, setStatus] = useState<UpdaterStatus | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [toastDismissed, setToastDismissed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');

  const fetchStatus = useCallback(async (force = false, allowDownload?: boolean) => {
    try {
      const idle = allowDownload ?? (force || isIdleForBackgroundDownload());
      const params = new URLSearchParams();
      if (force) params.set('force', '1');
      params.set('idle', idle ? '1' : '0');
      const res = await fetch(`/api/updater?${params.toString()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as UpdaterStatus;
      setStatus(data);
    } catch {
      // 网络离线或服务重启中忽略
    }
  }, []);

  // 启动 12 秒后静默检查一次（不抢占首屏加载），之后每 2 小时自动检查
  useEffect(() => {
    const initial = window.setTimeout(() => {
      void fetchStatus(false);
    }, 12_000);
    const periodic = window.setInterval(() => {
      void fetchStatus(false);
    }, PERIODIC_CHECK_MS);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(periodic);
    };
  }, [fetchStatus]);

  // 发现新版本但当时正在看片（available 状态）：每 60 秒检测一次是否进入闲时，进入闲时立即自动后台下载
  useEffect(() => {
    if (status?.state !== 'available') return;
    const t = window.setInterval(() => {
      if (isIdleForBackgroundDownload()) {
        void fetchStatus(false, true);
      }
    }, 60_000);
    return () => window.clearInterval(t);
  }, [status?.state, fetchStatus]);

  // 后台下载中时每 3 秒轮询一次进度，下载完即停止高频轮询
  useEffect(() => {
    if (status?.state !== 'downloading') return;
    const t = window.setInterval(() => {
      void fetchStatus(false, true);
    }, 3000);
    return () => window.clearInterval(t);
  }, [status?.state, fetchStatus]);

  // 同步当前版本是否已在本会话关闭过右下角轻提示
  useEffect(() => {
    if (!status?.latestVersion) return;
    try {
      const key = `lumina-update-toast-dismissed:${status.latestVersion}`;
      setToastDismissed(sessionStorage.getItem(key) === '1');
    } catch {
      setToastDismissed(false);
    }
  }, [status?.latestVersion]);

  const dismissReadyToast = useCallback(() => {
    setToastDismissed(true);
    if (status?.latestVersion) {
      try {
        sessionStorage.setItem(`lumina-update-toast-dismissed:${status.latestVersion}`, '1');
      } catch {
        // 忽略隐私模式存储限制
      }
    }
  }, [status?.latestVersion]);

  const handleApply = async () => {
    setApplying(true);
    setApplyError('');
    try {
      const res = await fetch('/api/updater', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply' }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      if (!res.ok || !data.ok) {
        setApplying(false);
        setApplyError(
          res.status === 401
            ? '需要管理权限：请先点击右上角「设置」输入密码解锁后再更新'
            : data.message || data.error || '启动自我更新失败'
        );
        return;
      }
      // 轮询等待新版本服务重新拉起后自动刷新页面
      const waitReconnect = window.setInterval(async () => {
        try {
          const ping = await fetch('/api/status', { cache: 'no-store' });
          if (ping.ok) {
            window.clearInterval(waitReconnect);
            window.location.reload();
          }
        } catch {
          // 重启替换期间连接会短暂断开，继续等待
        }
      }, 1500);
      // 最多等待 90 秒后停止轮询
      window.setTimeout(() => window.clearInterval(waitReconnect), 90_000);
    } catch (err) {
      setApplying(false);
      setApplyError(err instanceof Error ? err.message : '请求更新失败');
    }
  };

  if (!status || !status.latestVersion) return null;
  if (
    status.state !== 'available' &&
    status.state !== 'downloading' &&
    status.state !== 'ready' &&
    status.state !== 'applying' &&
    status.state !== 'error'
  ) {
    return null;
  }

  const isAvailable = status.state === 'available';
  const isReady = status.state === 'ready';
  const isDownloading = status.state === 'downloading';
  const isError = status.state === 'error';
  const showReadyToast = isReady && !dialogOpen && !toastDismissed && !applying;

  return (
    <>
      <button
        type="button"
        onClick={() => setDialogOpen(true)}
        className={cn(
          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-all shrink-0',
          isReady
            ? 'bg-accent/15 border-accent/60 text-accent hover:bg-accent hover:text-white shadow-sm'
            : isError
              ? 'bg-danger/10 border-danger/40 text-danger hover:bg-danger/20'
              : 'bg-chip border-line text-muted hover:text-content hover:border-accent/40'
        )}
        title={
          isReady
            ? `新版本 v${status.latestVersion} 已在后台闲时下载完成，点击更新并重启`
            : isAvailable
              ? `发现新版本 v${status.latestVersion}，将在空闲时自动后台下载`
              : isError
                ? `新版本 v${status.latestVersion} 下载遇到问题，点击重试或查看原因`
                : `正在后台静默下载新版本 v${status.latestVersion}（${status.progress}%）`
        }
      >
        <span
          className={cn(
            'w-1.5 h-1.5 rounded-full shrink-0',
            isReady
              ? 'bg-emerald-400 animate-pulse'
              : isError
                ? 'bg-danger'
                : 'bg-amber-400 animate-pulse'
          )}
        />
        {isDownloading ? (
          <span className="tabular-nums">
            v{status.latestVersion} 下载中 {status.progress}%
          </span>
        ) : isAvailable ? (
          <span>新版本 v{status.latestVersion}</span>
        ) : isError ? (
          <span>新版本 v{status.latestVersion} · 点击重试</span>
        ) : (
          <span>新版本 v{status.latestVersion} · 点击更新</span>
        )}
      </button>

      {/* 后台闲时预下载完成后，在右下角弹出一次不打扰观看的轻量更新卡片（Portal 到 body，避免被 sticky header 的 backdrop-filter 裁切） */}
      {showReadyToast &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="status"
            aria-live="polite"
            className="fixed right-4 bottom-4 z-[65] w-[320px] max-w-[calc(100vw-2rem)] rounded-2xl border border-accent/40 bg-surface-raised/95 backdrop-blur-md shadow-2xl p-3.5 text-xs animate-fade-in"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="font-semibold text-content truncate">
                  新版本 v{status.latestVersion} 已就绪
                </span>
              </div>
              <button
                type="button"
                onClick={dismissReadyToast}
                aria-label="稍后提醒"
                className="p-0.5 rounded text-faint hover:text-content hover:bg-hover transition-colors"
              >
                <Icon name="close" className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="mt-1.5 text-xs text-muted leading-relaxed">
              {status.canSelfUpdate
                ? '安装包已在后台闲时下载完成，点击即可自动更新并重启（保留全部配置）。'
                : '发现新版本，点击查看更新内容并下载安装。'}
            </p>
            <div className="mt-2.5 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={dismissReadyToast}
                className="px-2 py-1 rounded-md text-xs text-muted hover:text-content hover:bg-hover transition-colors"
              >
                稍后再说
              </button>
              <button
                type="button"
                onClick={() => {
                  dismissReadyToast();
                  setDialogOpen(true);
                }}
                className="px-2.5 py-1 rounded-md text-xs bg-chip text-content hover:bg-hover transition-colors"
              >
                查看详情
              </button>
              {status.canSelfUpdate && (
                <button
                  type="button"
                  onClick={() => {
                    dismissReadyToast();
                    setDialogOpen(true);
                    void handleApply();
                  }}
                  className="px-2.5 py-1 rounded-md text-xs font-medium bg-accent text-on-accent hover:bg-accent-hover transition-colors"
                >
                  立即更新
                </button>
              )}
            </div>
          </div>,
          document.body
        )}

      {dialogOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="发现新版本"
            className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in"
            onClick={(e) => {
              if (e.target === e.currentTarget && !applying) setDialogOpen(false);
            }}
          >
          <div className="w-full max-w-md rounded-2xl border border-line bg-surface-raised shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-b border-line">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
                <h2 className="text-sm font-semibold text-content truncate">
                  发现新版本 v{status.latestVersion}
                </h2>
              </div>
              {!applying && (
                <button
                  type="button"
                  onClick={() => setDialogOpen(false)}
                  aria-label="关闭"
                  className="p-1 rounded-lg text-muted hover:text-content hover:bg-hover transition-colors"
                >
                  <Icon name="close" className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="p-5 space-y-3.5 text-xs">
              <div className="flex items-center justify-between text-muted">
                <span>当前版本：v{status.currentVersion}</span>
                <span className="text-accent font-semibold">最新版本：v{status.latestVersion}</span>
              </div>

              {isDownloading && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-faint tabular-nums">
                    <span>正在后台静默下载安装包...</span>
                    <span>
                      {formatMB(status.downloadedBytes)}
                      {status.totalBytes > 0 ? ` / ${formatMB(status.totalBytes)}` : ''} ({status.progress}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-chip overflow-hidden">
                    <div
                      className="h-full bg-accent transition-all duration-300"
                      style={{ width: `${Math.max(5, status.progress)}%` }}
                    />
                  </div>
                </div>
              )}

              {isReady && status.canSelfUpdate && !applying && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-3 py-2 text-emerald-300">
                  安装包已提前在后台下载完成，点击下方按钮即可自动替换并重启生效（保留你的全部个人配置与片单）。
                </div>
              )}

              {applying && (
                <div className="rounded-xl bg-accent/10 border border-accent/30 px-3 py-2.5 text-accent">
                  正在安装新版本并重启 光影 · LuminaTV，重启完成后本页将自动刷新...
                </div>
              )}

              {applyError && (
                <div className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-danger">
                  {applyError}
                </div>
              )}

              {isError && status.error && (
                <div className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-danger">
                  {status.error}
                </div>
              )}

              {!status.canSelfUpdate && status.selfUpdateHint && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-amber-300">
                  {status.selfUpdateHint}
                </div>
              )}

              {status.releaseNotes && (
                <div className="max-h-52 overflow-y-auto scrollbar-thin rounded-xl bg-card border border-line/60 p-3 text-muted leading-relaxed space-y-1.5">
                  {status.releaseNotes
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean)
                    .map((line, idx) => {
                      const heading = line.replace(/^#{1,4}\s+/, '');
                      if (heading !== line) {
                        return (
                          <div key={idx} className="font-semibold text-content text-xs pt-0.5">
                            {heading}
                          </div>
                        );
                      }
                      const clean = line.replace(/^[-*]\s+/, '• ');
                      const parts = clean.split(/(\*\*[^*]+\*\*)/g);
                      return (
                        <p key={idx} className="text-xs leading-relaxed">
                          {parts.map((p, i) =>
                            p.startsWith('**') && p.endsWith('**') ? (
                              <strong key={i} className="text-content font-semibold">
                                {p.slice(2, -2)}
                              </strong>
                            ) : (
                              <span key={i}>{p}</span>
                            )
                          )}
                        </p>
                      );
                    })}
                </div>
              )}

              <div className="pt-1 flex items-center justify-end gap-2">
                {!applying && (
                  <button
                    type="button"
                    onClick={() => setDialogOpen(false)}
                    className="btn-ghost btn-sm"
                  >
                    稍后再说
                  </button>
                )}

                {isAvailable && status.canSelfUpdate && (
                  <button
                    type="button"
                    onClick={() => void fetchStatus(false, true)}
                    className="btn-primary btn-sm"
                  >
                    立即后台下载
                  </button>
                )}

                {isError && status.canSelfUpdate && (
                  <button
                    type="button"
                    onClick={() => void fetchStatus(true, true)}
                    className="btn-primary btn-sm"
                  >
                    重新下载安装包
                  </button>
                )}

                {status.canSelfUpdate && !isError && !isAvailable ? (
                  <button
                    type="button"
                    disabled={!isReady || applying}
                    onClick={() => void handleApply()}
                    className="btn-primary btn-sm disabled:opacity-50"
                  >
                    {applying
                      ? '正在重启更新...'
                      : isDownloading
                        ? `后台下载中 (${status.progress}%)`
                        : '立即更新并重启'}
                  </button>
                ) : (
                  status.releaseUrl && (
                    <a
                      href={status.releaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-primary btn-sm"
                    >
                      前往 GitHub 下载
                    </a>
                  )
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
