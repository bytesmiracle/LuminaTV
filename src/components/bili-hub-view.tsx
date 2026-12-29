'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  BILI_HUB_CATEGORIES,
  type BiliHubCategoryId,
  type BiliHubItem,
  type BiliHubResponse,
} from '@/lib/bili-hub-types';
import { BILI_RECAP_SOURCE_KEY } from '@/lib/recap-types';
import { tryOpenDesktopVodWindow } from '@/lib/desktop-window';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { useTvMode } from '@/components/tv-shell';
import { cn } from '@/lib/utils';

function formatPlayCount(n: number): string {
  if (!n || n <= 0) return '';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}

export function BiliHubView() {
  const router = useRouter();
  const tvActive = useTvMode();
  const [category, setCategory] = useState<BiliHubCategoryId>('popular');
  const [draftQuery, setDraftQuery] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<BiliHubItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [weeklyLabel, setWeeklyLabel] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const loadList = useCallback(
    async (opts: { cat: BiliHubCategoryId; q: string; pg: number; append: boolean }) => {
      if (opts.append) setLoadingMore(true);
      else {
        setLoading(true);
        setError('');
      }
      try {
        const sp = new URLSearchParams({
          category: opts.cat,
          page: String(opts.pg),
        });
        if (opts.q) sp.set('q', opts.q);
        const res = await fetch(`/api/bili-hub?${sp.toString()}`);
        const data = (await res.json()) as BiliHubResponse & { error?: string };
        if (!res.ok) throw new Error(data.error || 'B站精选加载失败');
        setItems((prev) => {
          if (!opts.append) return data.items;
          const seen = new Set(prev.map((x) => x.bvid));
          return [...prev, ...data.items.filter((x) => !seen.has(x.bvid))];
        });
        setHasMore(Boolean(data.hasMore));
        setWeeklyLabel(data.weeklyLabel || '');
        setPage(opts.pg);
      } catch (err) {
        if (!opts.append) {
          setError(err instanceof Error ? err.message : 'B站精选加载失败');
          setItems([]);
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadList({ cat: category, q: query, pg: 1, append: false });
  }, [category, query, loadList]);

  const openVideo = (item: BiliHubItem) => {
    const sp = new URLSearchParams({
      source: BILI_RECAP_SOURCE_KEY,
      id: item.bvid,
      title: item.title,
      index: '0',
    });
    const href = `/watch?${sp.toString()}`;
    if (tryOpenDesktopVodWindow(href, item.title)) return;
    router.push(href);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-content flex items-center gap-2">
            <span>B站精选</span>
            {weeklyLabel && category === 'weekly' && !query && (
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-accent/15 text-accent">
                {weeklyLabel}
              </span>
            )}
          </h2>
          <p className="text-xs text-faint mt-0.5">
            全站热门、每周必看、纪录片、科技与美食探店 · 免登录直连播放
          </p>
        </div>

        {!tvActive && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(draftQuery.trim());
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={draftQuery}
              onChange={(e) => setDraftQuery(e.target.value)}
              placeholder="搜 B 站视频 / UP主 / 纪录片..."
              className="w-56 sm:w-64 px-3 py-1.5 rounded-xl bg-chip border border-line/70 text-xs text-content placeholder:text-faint focus:outline-none focus:border-accent"
            />
            <button type="submit" className="btn-primary btn-sm text-xs px-3.5">
              搜索
            </button>
            {query && (
              <button
                type="button"
                onClick={() => {
                  setDraftQuery('');
                  setQuery('');
                }}
                className="btn-ghost btn-sm text-xs"
              >
                清除
              </button>
            )}
          </form>
        )}
      </div>

      {/* 分类标签 */}
      <div className="flex flex-wrap items-center gap-2">
        {BILI_HUB_CATEGORIES.map((c) => {
          const active = !query && category === c.id;
          return (
            <button
              key={c.id}
              type="button"
              data-tv-focus="1"
              onClick={() => {
                setQuery('');
                setDraftQuery('');
                setCategory(c.id);
              }}
              className={cn(
                'px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all',
                active
                  ? 'bg-accent text-on-accent font-semibold shadow-sm'
                  : 'bg-chip text-muted hover:text-content hover:bg-chip-hover'
              )}
            >
              {c.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <LoadingState label="正在拉取 B 站精选视频..." />
      ) : error ? (
        <ErrorState
          message={error}
          onRetry={() => void loadList({ cat: category, q: query, pg: 1, append: false })}
        />
      ) : items.length === 0 ? (
        <EmptyState title="暂无匹配视频" description="试试切换其他分类或更换关键词" />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {items.map((item) => (
              <button
                key={item.bvid}
                type="button"
                data-tv-focus="1"
                onClick={() => openVideo(item)}
                className="card group text-left rounded-2xl overflow-hidden bg-surface-raised/60 border border-line/70 hover:border-accent/60 transition-all flex flex-col"
              >
                <div className="relative aspect-video w-full bg-chip overflow-hidden">
                  {item.cover && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.cover}
                      alt={item.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                  )}
                  {item.duration && (
                    <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-[11px] text-white tabular-nums">
                      {item.duration}
                    </span>
                  )}
                  {item.playCount > 0 && (
                    <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/65 text-[11px] text-white/90 tabular-nums">
                      ▶ {formatPlayCount(item.playCount)}
                    </span>
                  )}
                </div>
                <div className="p-3 space-y-1 flex-1 flex flex-col justify-between">
                  <div className="text-sm font-semibold text-content line-clamp-2 leading-snug">
                    {item.title}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-faint pt-1">
                    <span className="truncate">{item.author}</span>
                    {item.tname && <span className="shrink-0 px-1.5 py-0.5 rounded bg-chip">{item.tname}</span>}
                  </div>
                </div>
              </button>
            ))}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                data-tv-focus="1"
                disabled={loadingMore}
                onClick={() => void loadList({ cat: category, q: query, pg: page + 1, append: true })}
                className="px-6 py-2 rounded-xl bg-chip hover:bg-chip-hover text-xs font-medium text-content disabled:opacity-50"
              >
                {loadingMore ? '加载中…' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
