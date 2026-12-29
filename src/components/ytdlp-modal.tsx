'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { tryOpenDesktopVodWindow } from '@/lib/desktop-window';
import { enqueueDownload } from '@/components/download-manager';
import { useToast } from '@/components/toast';
import { cn, formatTime } from '@/lib/utils';

type CookieMode = 'none' | 'edge' | 'chrome';

interface StatusData {
  installed: boolean;
  version: string;
  platform: string;
}

interface ExtractData {
  title: string;
  uploader: string;
  duration: number;
  thumbnail: string;
  extractor: string;
  streamUrl: string;
  ext: string;
  webpageUrl: string;
}

export function YtDlpModal() {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<StatusData | null>(null);
  const [installing, setInstalling] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [cookieMode, setCookieMode] = useState<CookieMode>('none');
  const [extracting, setExtracting] = useState(false);
  const [result, setResult] = useState<ExtractData | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      setError('');
      void fetch('/api/ytdlp')
        .then((r) => (r.ok ? r.json() : null))
        .then((d: StatusData | null) => {
          if (d) setStatus(d);
        })
        .catch(() => {});
    };
    window.addEventListener('lumina:open-ytdlp', onOpen);
    return () => window.removeEventListener('lumina:open-ytdlp', onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  if (!open) return null;

  const handleInstall = async () => {
    setInstalling(true);
    setError('');
    try {
      const res = await fetch('/api/ytdlp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'install' }),
      });
      const data = (await res.json()) as StatusData & { error?: string };
      if (!res.ok) throw new Error(data.error || '下载 yt-dlp 失败');
      setStatus(data);
      toast(`yt-dlp ${data.version} 已就绪`, 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : '下载 yt-dlp 失败');
    } finally {
      setInstalling(false);
    }
  };

  const handleExtract = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim();
    if (!raw || extracting) return;
    // 自动提取分享文案里的 http(s) 链接（支持抖音/小红书直接粘贴整段分享口令）
    const urlMatch = /https?:\/\/[^\s"'<>]+/i.exec(raw);
    const cleanUrl = urlMatch ? urlMatch[0] : raw;

    setExtracting(true);
    setError('');
    setResult(null);
    try {
      const res = await fetch('/api/ytdlp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'extract',
          url: cleanUrl,
          browserCookies: cookieMode,
        }),
      });
      const data = (await res.json()) as ExtractData & { error?: string };
      if (!res.ok) throw new Error(data.error || '链接解析失败');
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '链接解析失败');
    } finally {
      setExtracting(false);
    }
  };

  const handlePlay = () => {
    if (!result) return;
    const isHls = result.ext === 'm3u8' || /\.m3u8(?:$|\?)/i.test(result.streamUrl);
    const playUrl = isHls
      ? `/api/proxy?url=${encodeURIComponent(result.streamUrl)}`
      : `/api/proxy?url=${encodeURIComponent(result.streamUrl)}&native=1`;
    const sp = new URLSearchParams({
      source: 'ytdlp',
      url: playUrl,
      title: result.title,
    });
    const href = `/watch?${sp.toString()}`;
    setOpen(false);
    if (tryOpenDesktopVodWindow(href, result.title)) return;
    router.push(href);
  };

  const handleDownload = () => {
    if (!result) return;
    enqueueDownload({
      url: result.streamUrl,
      title: result.title,
      format: 'MP4',
    });
    toast(`已加入下载队列：${result.title}`, 'success');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="万能链接解析"
        className="w-full max-w-xl rounded-2xl bg-surface-raised border border-line/80 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line/70">
          <div>
            <h3 className="text-base font-bold text-content">万能链接解析（yt-dlp）</h3>
            <p className="text-[11px] text-faint mt-0.5">
              支持抖音、小红书、B站、YouTube、微博、TikTok 等 1000+ 站点无水印播放与下载
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="px-2.5 py-1 rounded-lg bg-chip hover:bg-hover text-xs text-muted hover:text-content"
          >
            关闭
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* yt-dlp 引擎状态 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface/70 border border-line/60 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  'w-2 h-2 rounded-full',
                  status?.installed ? 'bg-emerald-400' : 'bg-amber-400'
                )}
              />
              <span className="text-content font-medium">
                {status === null
                  ? '正在检测引擎...'
                  : status.installed
                    ? `yt-dlp ${status.version} 已就绪`
                    : '尚未安装 yt-dlp（按需下载，不占安装包体积）'}
              </span>
            </div>
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstall()}
              className="px-3 py-1 rounded-lg bg-accent/15 text-accent hover:bg-accent hover:text-on-accent font-medium transition-colors disabled:opacity-50"
            >
              {installing ? '正在下载…' : status?.installed ? '更新引擎' : '一键下载 yt-dlp'}
            </button>
          </div>

          {/* 粘贴链接表单 */}
          <form onSubmit={handleExtract} className="space-y-3">
            <textarea
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              rows={2}
              placeholder="直接粘贴视频链接或整段抖音/小红书分享口令..."
              className="w-full rounded-xl bg-chip border border-line/70 px-3 py-2 text-xs text-content placeholder:text-faint focus:outline-none focus:border-accent resize-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs text-faint">
                <span>浏览器 Cookie：</span>
                {(['none', 'edge', 'chrome'] as CookieMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setCookieMode(m)}
                    className={cn(
                      'px-2.5 py-1 rounded-lg text-[11px] transition-colors',
                      cookieMode === m
                        ? 'bg-accent text-on-accent font-semibold'
                        : 'bg-chip text-muted hover:text-content'
                    )}
                  >
                    {m === 'none' ? '不使用' : m === 'edge' ? 'Edge（抖音推荐）' : 'Chrome'}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                disabled={extracting || !urlInput.trim()}
                className="btn-primary btn-sm px-4 text-xs disabled:opacity-50"
              >
                {extracting ? '正在解析…' : '解析视频'}
              </button>
            </div>
          </form>

          {error && (
            <div className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-danger break-all">
              {error}
            </div>
          )}

          {result && (
            <div className="rounded-xl border border-line/70 bg-surface/80 p-3.5 space-y-3">
              <div className="flex gap-3">
                {result.thumbnail && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={result.thumbnail}
                    alt={result.title}
                    referrerPolicy="no-referrer"
                    className="w-28 h-16 rounded-lg object-cover bg-chip shrink-0"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-sm font-semibold text-content line-clamp-2">{result.title}</div>
                  <div className="text-[11px] text-faint flex flex-wrap items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-chip text-accent">{result.extractor}</span>
                    {result.uploader && <span>{result.uploader}</span>}
                    {result.duration > 0 && <span>{formatTime(result.duration)}</span>}
                  </div>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="px-3.5 py-1.5 rounded-xl bg-chip hover:bg-chip-hover text-xs text-content font-medium"
                >
                  无水印下载 MP4
                </button>
                <button
                  type="button"
                  onClick={handlePlay}
                  className="btn-primary btn-sm px-4 text-xs font-semibold"
                >
                  ▶ 立即大屏播放
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
