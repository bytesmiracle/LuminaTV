'use client';

import { useEffect, useState } from 'react';
import { getCurrentAppVersion, LUMINA_GITHUB_REPO } from '@/lib/app-version';
import { BRAND } from '@/lib/brand';

/** 本项目最新 Release 检测接口，用于页脚版本号提示 */
const LUMINA_LATEST_RELEASE_API = `https://api.github.com/repos/${LUMINA_GITHUB_REPO}/releases/latest`;

/** 页脚版本号的更新检测结果 */
type AppUpdateState = { status: 'checking' | 'latest' | 'newer'; latest?: string };

/** 点分版本号比较：a 大于 b 返回正数 */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 检测 LuminaTV 自身 GitHub Releases 是否有新版；失败时静默返回 null */
function useLuminaFooterUpdate(current: string): AppUpdateState | null {
  const [state, setState] = useState<AppUpdateState | null>({ status: 'checking' });
  useEffect(() => {
    if (!current || current === 'dev') {
      setState(null);
      return;
    }
    const cacheKey = `lumina-latest-release:${current}`;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        setState(
          compareVersions(cached, current) > 0
            ? { status: 'newer', latest: cached }
            : { status: 'latest' },
        );
        return;
      }
    } catch {
      /* 隐私模式忽略 */
    }
    let alive = true;
    fetch(LUMINA_LATEST_RELEASE_API)
      .then((r) => (r.ok ? r.json() : null))
      .then((rel: { tag_name?: string } | null) => {
        const name = rel?.tag_name?.replace(/^v/i, '');
        if (!name || !alive) return;
        try {
          sessionStorage.setItem(cacheKey, name);
        } catch {
          /* 忽略 */
        }
        setState(
          compareVersions(name, current) > 0
            ? { status: 'newer', latest: name }
            : { status: 'latest' },
        );
      })
      .catch(() => {
        if (alive) setState(null);
      });
    return () => {
      alive = false;
    };
  }, [current]);
  return state;
}

/** 页脚项目链接上的悬停提示：显示当前版本检测结果 */
function UpdateTip({ update }: { update: AppUpdateState | null }) {
  const tip =
    update === null
      ? null
      : update.status === 'newer'
        ? `发现新版本 v${update.latest}（点击前往下载）`
        : update.status === 'latest'
          ? '已是最新版本 · 点击访问项目主页'
          : '正在检测新版本…';
  if (!tip) return null;
  return (
    <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-chip px-2 py-1 text-faint shadow-sm group-hover:block">
      {tip}
    </span>
  );
}

/** 全站统一页脚：展示 LuminaTV 版本号与开源主页链接 + 对上游 LibreTV 的文本致谢 */
export function SiteFooter() {
  const appVersion = getCurrentAppVersion();
  const appUpdate = useLuminaFooterUpdate(appVersion);
  return (
    <footer className="border-t border-line/80 bg-surface/40 py-5 pb-[calc(1.25rem_+_env(safe-area-inset-bottom))]">
      <div className="w-full px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-xs text-faint">
        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
          <a
            href={BRAND.repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="group relative inline-flex items-center gap-1.5 font-medium text-muted hover:text-accent transition-colors"
          >
            <span>{BRAND.fullTitle}</span>
            <span className="inline-flex items-center rounded-full border border-line bg-chip px-2 py-0.5 text-[11px] font-mono tabular-nums text-content group-hover:border-accent/40 group-hover:text-accent transition-colors">
              v{appVersion}
            </span>
            <UpdateTip update={appUpdate} />
          </a>
          <span aria-hidden="true" className="text-line">·</span>
          <a
            href={BRAND.releasesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-faint hover:text-accent transition-colors"
          >
            版本下载
          </a>
        </div>
        <p className="text-center sm:text-right">
          感谢开源项目 <span className="text-muted font-medium">{BRAND.upstream.name}</span> 启发 · {BRAND.upstream.license}
        </p>
      </div>
    </footer>
  );
}
