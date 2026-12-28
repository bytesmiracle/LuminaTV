'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { ErrorState } from '@/components/states';
import { LUMINA_APP_VERSION } from '@/lib/app-version';

/**
 * 路由段级错误边界：捕获页面渲染/数据异常，避免落到 Next 默认英文白屏。
 * 刻意不放 Header——它依赖 zustand store，若异常源正是 store 会二次崩溃。
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[LibreTV] 页面渲染异常:', error);
  }, [error]);

  const isChunkError =
    /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module/i.test(
      `${error.name} ${error.message}`
    );

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 flex flex-col items-center justify-center px-4 gap-3">
        <ErrorState
          message={
            isChunkError
              ? '站点刚刚完成更新，请刷新页面加载最新版本。'
              : '页面出了点问题，请重试。若持续失败请返回首页。'
          }
          onRetry={() => {
            if (isChunkError) window.location.reload();
            else reset();
          }}
          retryLabel={isChunkError ? '刷新页面' : '重试'}
        />
        <div className="text-[11px] text-faint/90 max-w-md text-center space-y-1 break-all">
          <p>
            当前版本：LuminaTV v{LUMINA_APP_VERSION}
            {typeof navigator !== 'undefined' && /Chrome\/([\d.]+)/.exec(navigator.userAgent)
              ? ` · 内核：WebView Chromium ${/Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1]}`
              : ''}
          </p>
          {error?.message && (
            <p className="text-faint/80">
              {error.name ? `${error.name}: ` : ''}
              {error.message}
            </p>
          )}
          <p className="text-amber-400/90">
            提示：请先升级到最新版 LuminaTV 后重试；如问题持续，请截图本页反馈。
          </p>
        </div>
      </main>
      <footer className="border-t border-line py-4">
        <p className="text-center text-xs text-faint">
          问题持续存在？{' '}
          <Link href="/" className="hover:text-accent">
            返回首页
          </Link>
        </p>
      </footer>
    </div>
  );
}
