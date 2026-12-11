'use client';

import { useCallback, useEffect, useState } from 'react';
import type { UpdaterStatus } from '@/lib/auto-updater';
import { cn } from '@/lib/utils';
import { Icon } from './icon';

function formatMB(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 首页顶部自动更新胶囊 + 一键重启更新弹窗：
 * - 无新版本时完全隐身（不占任何空间）；
 * - 后台发现新版本后自动静默预下载，顶栏显示下载进度；
 * - 预下载完成后变为醒目「新版本 vX.Y.Z · 点击更新」按钮，点击即可一键替换并重启生效。
 */
export function HeaderUpdatePill() {
  const [status, setStatus] = useState<UpdaterStatus | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');

  const fetchStatus = useCallback(async (force = false) => {
    try {
      const res = await fetch(force ? '/api/updater?force=1' : '/api/updater', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as UpdaterStatus;
      setStatus(data);
    } catch {
      // 网络离线或服务重启中忽略
    }
  }, []);

  // 延迟 4 秒后检查更新，不抢占首屏加载带宽
  useEffect(() => {
    const initial = window.setTimeout(() => {
      void fetchStatus(false);
    }, 4000);
    return () => window.clearTimeout(initial);
  }, [fetchStatus]);

  // 后台下载中时每 2.5 秒轮询一次进度，下载完即停止高频轮询
  useEffect(() => {
    if (status?.state !== 'downloading') return;
    const t = window.setInterval(() => {
      void fetchStatus(false);
    }, 2500);
    return () => window.clearInterval(t);
  }, [status?.state, fetchStatus]);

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
    status.state !== 'downloading' &&
    status.state !== 'ready' &&
    status.state !== 'applying' &&
    status.state !== 'error'
  ) {
    return null;
  }

  const isReady = status.state === 'ready';
  const isDownloading = status.state === 'downloading';
  const isError = status.state === 'error';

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
            ? `新版本 v${status.latestVersion} 已预下载就绪，点击更新并重启`
            : isError
              ? `新版本 v${status.latestVersion} 下载遇到问题，点击重试或查看原因`
              : `正在后台下载新版本 v${status.latestVersion}（${status.progress}%）`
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
        ) : isError ? (
          <span>新版本 v{status.latestVersion} · 点击重试</span>
        ) : (
          <span>新版本 v{status.latestVersion} · 点击更新</span>
        )}
      </button>

      {dialogOpen && (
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
                  <div className="flex items-center justify-between text-[11px] text-faint tabular-nums">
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
                <div className="max-h-48 overflow-y-auto scrollbar-thin rounded-xl bg-card border border-line/60 p-3 text-muted leading-relaxed whitespace-pre-line">
                  {status.releaseNotes}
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

                {isError && status.canSelfUpdate && (
                  <button
                    type="button"
                    onClick={() => void fetchStatus(true)}
                    className="btn-primary btn-sm"
                  >
                    重新下载安装包
                  </button>
                )}

                {status.canSelfUpdate && !isError ? (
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
        </div>
      )}
    </>
  );
}
