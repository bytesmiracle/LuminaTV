'use client';

import { useEffect } from 'react';
import { LUMINA_APP_VERSION } from '@/lib/app-version';

const CHUNK_RELOAD_KEY = 'lumina-chunk-reload-once';

/**
 * 根布局级错误兜底：layout 本身崩溃时启用，必须自带 <html>/<body>。
 * 此时主题脚本等均已失效，用内联样式保证基本可读。
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const errMsg = (error?.message || '').trim().slice(0, 220);
  const isChunkError =
    /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module/i.test(
      `${error?.name || ''} ${error?.message || ''}`
    );
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const chromeMatch = /Chrome\/([\d.]+)/.exec(ua);
  const webviewVer = chromeMatch ? `WebView Chromium ${chromeMatch[1]}` : '';

  useEffect(() => {
    if (!isChunkError || typeof window === 'undefined') return;
    // 升级后旧缓存 index.html 引用旧 chunk 哈希时，仅自动刷新一次避免死循环
    try {
      if (!window.sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
        window.sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
        window.location.reload();
      }
    } catch {
      // sessionStorage 不可用时交由用户手动刷新
    }
  }, [isChunkError]);

  const handleReload = () => {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.removeItem(CHUNK_RELOAD_KEY);
    } catch {
      // 忽略
    }
    window.location.reload();
  };

  return (
    <html lang="zh-CN">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          background: '#0b101a',
          color: '#c9d1d9',
          fontFamily: 'system-ui, sans-serif',
          textAlign: 'center',
          padding: 16,
        }}
      >
        <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>
          {isChunkError
            ? '检测到应用资源已更新或缓存过期，请刷新页面重试。'
            : '应用发生严重错误，请刷新页面重试。'}
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            onClick={isChunkError ? handleReload : reset}
            style={{
              padding: '7px 18px',
              borderRadius: 6,
              border: '1px solid #f59e0b',
              background: '#f59e0b',
              color: '#0b101a',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {isChunkError ? '刷新页面' : '重试'}
          </button>
          <button
            onClick={handleReload}
            style={{
              padding: '7px 18px',
              borderRadius: 6,
              border: '1px solid #2a3441',
              background: '#151b26',
              color: '#c9d1d9',
              cursor: 'pointer',
            }}
          >
            强制刷新
          </button>
        </div>
        <div style={{ maxWidth: 560, fontSize: 12, color: '#94a3b8', lineHeight: 1.6, wordBreak: 'break-word' }}>
          <p style={{ margin: '6px 0 0', color: '#e2e8f0' }}>
            当前版本：LuminaTV v{LUMINA_APP_VERSION}
            {webviewVer ? ` · 内核：${webviewVer}` : ''}
          </p>
          {errMsg && <p style={{ margin: '4px 0 0' }}>详情：{errMsg}</p>}
          {error.digest && <p style={{ margin: '2px 0 0' }}>错误编号：{error.digest}</p>}
          <p style={{ margin: '8px 0 0', color: '#f59e0b' }}>
            提示：
            {isChunkError
              ? '若覆盖升级后仍出现此错误，请清除应用数据/缓存或卸载旧版后重装最新版 LuminaTV。'
              : '请先前往 GitHub Releases 升级到最新版 LuminaTV 后重试；如仍报错，请将本页截图反馈。'}
          </p>
        </div>
      </body>
    </html>
  );
}
