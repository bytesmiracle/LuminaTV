'use client';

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
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const chromeMatch = /Chrome\/([\d.]+)/.exec(ua);
  const webviewVer = chromeMatch ? `WebView Chromium ${chromeMatch[1]}` : '';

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
        <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>应用发生严重错误，请刷新页面重试。</p>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            onClick={reset}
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
            重试
          </button>
          <button
            onClick={() => {
              if (typeof window !== 'undefined') window.location.reload();
            }}
            style={{
              padding: '7px 18px',
              borderRadius: 6,
              border: '1px solid #2a3441',
              background: '#151b26',
              color: '#c9d1d9',
              cursor: 'pointer',
            }}
          >
            刷新页面
          </button>
        </div>
        {(errMsg || webviewVer || error.digest) && (
          <div style={{ maxWidth: 520, fontSize: 11, color: '#7a8ca6', lineHeight: 1.5, wordBreak: 'break-word' }}>
            {errMsg && <p style={{ margin: '4px 0 0' }}>详情：{errMsg}</p>}
            {webviewVer && <p style={{ margin: '2px 0 0' }}>内核：{webviewVer}</p>}
            {error.digest && <p style={{ margin: '2px 0 0' }}>错误编号：{error.digest}</p>}
          </div>
        )}
      </body>
    </html>
  );
}
