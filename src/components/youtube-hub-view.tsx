'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_YOUTUBE_CHANNELS,
  type YouTubeChannelItem,
  type YouTubeVideoItem,
} from '@/lib/youtube-rss';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { useToast } from '@/components/toast';
import { cn } from '@/lib/utils';

const STORAGE_KEY = 'lumina-yt-channels-v1';

function loadSavedChannels(): YouTubeChannelItem[] {
  if (typeof window === 'undefined') return DEFAULT_YOUTUBE_CHANNELS;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_YOUTUBE_CHANNELS;
    const parsed = JSON.parse(raw) as YouTubeChannelItem[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_YOUTUBE_CHANNELS;
  } catch {
    return DEFAULT_YOUTUBE_CHANNELS;
  }
}

function formatViews(n?: number): string {
  if (!n || n <= 0) return '';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}

export function YouTubeHubView() {
  const { toast } = useToast();
  const [channels, setChannels] = useState<YouTubeChannelItem[]>(DEFAULT_YOUTUBE_CHANNELS);
  const [activeId, setActiveId] = useState<string>(DEFAULT_YOUTUBE_CHANNELS[0].id);
  const [videos, setVideos] = useState<YouTubeVideoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [addInput, setAddInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [activeVideo, setActiveVideo] = useState<YouTubeVideoItem | null>(null);

  useEffect(() => {
    const saved = loadSavedChannels();
    setChannels(saved);
    setActiveId(saved[0]?.id || DEFAULT_YOUTUBE_CHANNELS[0].id);
  }, []);

  const persistChannels = (next: YouTubeChannelItem[]) => {
    setChannels(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const fetchFeed = useCallback(async (channelId: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/youtube/feed?channelId=${encodeURIComponent(channelId)}`);
      const data = (await res.json()) as { videos?: YouTubeVideoItem[]; error?: string };
      if (!res.ok) throw new Error(data.error || '加载频道失败');
      setVideos(data.videos ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 YouTube 频道失败（需代理网络环境）');
      setVideos([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeId) void fetchFeed(activeId);
  }, [activeId, fetchFeed]);

  useEffect(() => {
    if (!activeVideo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setActiveVideo(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeVideo]);

  const handleAddChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = addInput.trim();
    if (!raw || adding) return;
    setAdding(true);
    try {
      const res = await fetch('/api/youtube/feed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: raw }),
      });
      const data = (await res.json()) as { channelId?: string; name?: string; error?: string };
      if (!res.ok || !data.channelId) throw new Error(data.error || '无法解析该频道');
      if (channels.some((c) => c.id === data.channelId)) {
        setActiveId(data.channelId);
        setAddInput('');
        toast('该频道已在订阅列表中', 'info');
        return;
      }
      const next: YouTubeChannelItem[] = [
        { id: data.channelId, name: data.name || data.channelId, category: '自定义' },
        ...channels,
      ];
      persistChannels(next);
      setActiveId(data.channelId);
      setAddInput('');
      toast(`已订阅频道「${data.name || data.channelId}」`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : '添加失败', 'error');
    } finally {
      setAdding(false);
    }
  };

  const handleRemoveChannel = (id: string) => {
    const next = channels.filter((c) => c.id !== id);
    const finalList = next.length > 0 ? next : DEFAULT_YOUTUBE_CHANNELS;
    persistChannels(finalList);
    if (activeId === id) setActiveId(finalList[0].id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-content">YouTube 频道订阅</h2>
          <p className="text-xs text-faint mt-0.5">
            基于官方公开 RSS 同步更新 · 免 API Key · 需在代理网络环境下访问
          </p>
        </div>

        <form onSubmit={handleAddChannel} className="flex items-center gap-2">
          <input
            type="text"
            value={addInput}
            onChange={(e) => setAddInput(e.target.value)}
            placeholder="粘贴频道链接 / @handle / UC... ID"
            className="w-60 sm:w-72 px-3 py-1.5 rounded-xl bg-chip border border-line/70 text-xs text-content placeholder:text-faint focus:outline-none focus:border-accent"
          />
          <button type="submit" disabled={adding} className="btn-primary btn-sm text-xs px-3.5 disabled:opacity-50">
            {adding ? '解析中…' : '+ 订阅频道'}
          </button>
        </form>
      </div>

      {/* 频道列表 */}
      <div className="flex flex-wrap items-center gap-2">
        {channels.map((ch) => {
          const active = activeId === ch.id;
          return (
            <div key={ch.id} className="inline-flex items-center">
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => setActiveId(ch.id)}
                className={cn(
                  'px-3.5 py-1.5 rounded-l-xl text-xs font-medium transition-all',
                  active
                    ? 'bg-accent text-on-accent font-semibold shadow-sm'
                    : 'bg-chip text-muted hover:text-content hover:bg-chip-hover'
                )}
              >
                {ch.name}
                <span className="ml-1.5 text-[10px] opacity-70">{ch.category}</span>
              </button>
              <button
                type="button"
                onClick={() => handleRemoveChannel(ch.id)}
                className="px-2 py-1.5 rounded-r-xl bg-chip text-faint hover:text-danger text-xs border-l border-line/50"
                title="取消订阅"
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      {loading ? (
        <LoadingState label="正在通过官方 RSS 拉取最新视频..." />
      ) : error ? (
        <ErrorState
          message={`${error}（如在国内网络，请确认系统代理已开启且桌面配置 proxy=auto）`}
          onRetry={() => void fetchFeed(activeId)}
        />
      ) : videos.length === 0 ? (
        <EmptyState title="该频道暂无公开视频" description="试试切换其他频道" />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {videos.map((v) => (
            <button
              key={v.videoId}
              type="button"
              data-tv-focus="1"
              onClick={() => setActiveVideo(v)}
              className="card group text-left rounded-2xl overflow-hidden bg-surface-raised/60 border border-line/70 hover:border-accent/60 transition-all flex flex-col"
            >
              <div className="relative aspect-video w-full bg-chip overflow-hidden">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={v.thumbnail}
                  alt={v.title}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                />
                {v.views ? (
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/65 text-[11px] text-white/90 tabular-nums">
                    ▶ {formatViews(v.views)}
                  </span>
                ) : null}
              </div>
              <div className="p-3 space-y-1 flex-1 flex flex-col justify-between">
                <div className="text-sm font-semibold text-content line-clamp-2 leading-snug">{v.title}</div>
                <div className="flex items-center justify-between text-[11px] text-faint pt-1">
                  <span className="truncate">{v.channelName}</span>
                  <span className="shrink-0 tabular-nums">{v.published ? v.published.slice(0, 10) : ''}</span>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* 无 Cookie 嵌入播放弹窗 */}
      {activeVideo && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setActiveVideo(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={activeVideo.title}
            className="w-full max-w-5xl rounded-2xl bg-surface-raised border border-white/10 overflow-hidden shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-line/70">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-content truncate">{activeVideo.title}</h3>
                <p className="text-xs text-faint truncate">{activeVideo.channelName}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={`https://www.youtube.com/watch?v=${encodeURIComponent(activeVideo.videoId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-ghost btn-sm text-xs"
                >
                  浏览器打开
                </a>
                <button
                  type="button"
                  onClick={() => setActiveVideo(null)}
                  className="px-3 py-1 rounded-lg bg-chip hover:bg-hover text-xs text-content"
                >
                  关闭 (Esc)
                </button>
              </div>
            </div>
            <div className="relative aspect-video bg-black">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(activeVideo.videoId)}?autoplay=1&rel=0`}
                title={activeVideo.title}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowFullScreen
                className="w-full h-full border-0"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
