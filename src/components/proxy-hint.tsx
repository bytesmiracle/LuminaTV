'use client';

import { useEffect, useState } from 'react';
import { useAuth } from './auth';

const DISMISS_KEY = 'luminatv-proxy-hint-dismissed';

/**
 * 对国内无代理用户的温和引导条（绝不弹窗打扰）：
 * 仅在服务端未检测到出站代理且用户未点击「不再提示」时显示。
 */
export function ProxyHint({ context = 'home' }: { context?: 'home' | 'live' }) {
  const { checked, proxyActive } = useAuth();
  const [dismissed, setDismissed] = useState(true);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }
  }, []);

  if (!checked || proxyActive || dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch { /* 忽略隐私模式 */ }
  };

  return (
    <div
      role="status"
      className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-content space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="leading-relaxed">
          <span className="font-semibold text-amber-500 mr-1">💡 走代理更精彩：</span>
          {context === 'live'
            ? '当前为直连模式，海外国际频道与部分体育台可能无法连通；开启代理后流畅度与可用频道将大幅提升。'
            : '当前为直连模式，若遇到豆瓣剧照/预告片或部分高速点播源超时，开启网络代理即可解锁全部内容。'}
        </p>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="tap inline-flex text-accent hover:underline font-medium"
          >
            {expanded ? '收起配置' : '查看配置方法'}
          </button>
          <button
            type="button"
            onClick={dismiss}
            className="tap inline-flex text-faint hover:text-content transition-colors"
          >
            不再提示
          </button>
        </div>
      </div>

      {expanded && (
        <div className="pt-2 border-t border-amber-500/20 text-xs text-muted space-y-1 leading-relaxed">
          <p>
            • <strong className="text-content">Windows / macOS 便携版</strong>：默认 <code className="text-accent">proxy=auto</code> 会自动跟随系统代理（直接打开本机代理软件重启即可）；也可编辑同目录 <code className="text-accent">LibreTV.ini</code> 填入 <code className="text-accent">proxy=http://127.0.0.1:你的端口</code>。
          </p>
          <p>
            • <strong className="text-content">Linux 服务器部署版</strong>：执行 <code className="text-accent">PROXY=http://127.0.0.1:7890 bash install.sh</code> 重新加载配置即可。
          </p>
        </div>
      )}
    </div>
  );
}
