'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import { tryOpenDesktopVodWindow } from '@/lib/desktop-window';
import { trySwitchVodMiniPlayer, useMiniPlayerStore } from '@/lib/mini-player';
import {
  BILI_RECAP_SOURCE_KEY,
  RECAP_CATEGORIES,
  RECAP_DURATION_OPTIONS,
  RECAP_SORT_OPTIONS,
  type RecapCategoryId,
  type RecapDurationFilter,
  type RecapSortOrder,
  type RecapVideoItem,
} from '@/lib/recap-types';
import { SmartImage } from './smart-image';
import { ErrorState } from './states';
import { useTvMode } from './tv-shell';

export function formatRecapPlays(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿播放`;
  if (count >= 10_000) return `${(count / 10_000).toFixed(1)}万播放`;
  return `${count}播放`;
}

export function buildRecapWatchHref(item: Pick<RecapVideoItem, 'bvid' | 'title'>): string {
  return `/watch?source=${encodeURIComponent(BILI_RECAP_SOURCE_KEY)}&id=${encodeURIComponent(item.bvid)}&index=0&title=${encodeURIComponent(item.title)}`;
}

export function handleRecapCardClick(
  e: React.MouseEvent,
  item: Pick<RecapVideoItem, 'bvid' | 'title'>
) {
  const watchHref = buildRecapWatchHref(item);
  if (tryOpenDesktopVodWindow(watchHref, item.title)) {
    e.preventDefault();
    return;
  }
  const curVod = useMiniPlayerStore.getState().vod;
  if (curVod && !curVod.mvId && !curVod.shortsId) {
    e.preventDefault();
    void trySwitchVodMiniPlayer({
      sourceKey: BILI_RECAP_SOURCE_KEY,
      vodId: item.bvid,
      title: item.title,
      watchHref,
      index: 0,
    });
  }
}

export function DramaRecapCard({
  item,
  imageProxyMode,
  customImageProxy,
}: {
  item: RecapVideoItem;
  imageProxyMode: 'direct' | 'proxy' | 'custom';
  customImageProxy: string;
}) {
  const watchHref = buildRecapWatchHref(item);
  const plays = formatRecapPlays(item.playCount);
  return (
    <Link
      href={watchHref}
      onClick={(e) => handleRecapCardClick(e, item)}
      className="card cursor-pointer hover:scale-[1.02] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
    >
      <div className="relative aspect-video bg-chip overflow-hidden">
        {item.cover ? (
          <SmartImage
            url={item.cover}
            mode={imageProxyMode}
            customProxy={customImageProxy}
            alt={item.title}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-faint text-xs">
            剧集速看
          </div>
        )}
        <span className="absolute top-1.5 left-1.5 tag bg-accent/90 text-on-accent font-medium">
          剧集速看
        </span>
        {item.duration && (
          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-medium tabular-nums">
            {item.duration}
          </span>
        )}
        {plays && (
          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/65 text-white/90 text-[10px]">
            {plays}
          </span>
        )}
      </div>
      <div className="p-2.5">
        <div
          className="text-xs font-medium text-content line-clamp-2 leading-snug min-h-[2.25rem]"
          title={item.title}
        >
          {item.title}
        </div>
        <div className="text-[11px] text-faint truncate mt-1 flex items-center justify-between gap-2">
          <span className="truncate">{item.author}</span>
          {item.year && <span className="shrink-0 tabular-nums">{item.year}</span>}
        </div>
      </div>
    </Link>
  );
}

export function DramaRecapView({
  resetNonce,
  onDirtyChange,
}: {
  resetNonce: number;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const tvActive = useTvMode();

  const [category, setCategory] = useState<RecapCategoryId>('all');
  const [duration, setDuration] = useState<RecapDurationFilter>('4');
  const [order, setOrder] = useState<RecapSortOrder>('totalrank');
  const [searchInput, setSearchInput] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rq = new URLSearchParams(window.location.search).get('rq') || '';
    if (rq) {
      setSearchInput(rq);
      setCommittedQuery(rq);
    }
  }, []);

  useEffect(() => {
    if (resetNonce === 0) return;
    setCategory('all');
    setDuration('4');
    setOrder('totalrank');
    setSearchInput('');
    setCommittedQuery('');
  }, [resetNonce]);

  useEffect(() => {
    onDirtyChange?.(
      category !== 'all' || duration !== '4' || order !== 'totalrank' || committedQuery.length > 0
    );
  }, [category, duration, order, committedQuery, onDirtyChange]);

  const query = useInfiniteQuery({
    queryKey: ['drama-recap', category, duration, order, committedQuery, yellowFilter],
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      api.recapList(
        {
          category,
          duration,
          order,
          q: committedQuery,
          page: pageParam,
          filterAdult: yellowFilter,
        },
        signal
      ),
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: RecapVideoItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.bvid)) continue;
        seen.add(item.bvid);
        out.push(item);
      }
    }
    return out;
  }, [query.data]);

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setCommittedQuery(searchInput.trim());
  };

  return (
    <div>
      {tvActive ? (
        <div className="bg-surface/70 border border-line rounded-2xl px-4 py-3 mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-content mr-1">
              剧集速看{committedQuery ? ` ·「${committedQuery}」` : '：'}
            </span>
            {RECAP_CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                data-tv-focus="1"
                onClick={() => {
                  setCommittedQuery('');
                  setSearchInput('');
                  setCategory(c.id);
                }}
                className={cn(
                  'px-3.5 py-1.5 rounded-xl text-sm transition-colors',
                  category === c.id && !committedQuery
                    ? 'bg-accent text-on-accent font-semibold'
                    : 'bg-chip text-muted hover:text-content'
                )}
              >
                {c.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-tv-focus="1"
            onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-tv-search', { detail: { scope: 'recap' } }))}
            className="px-4 py-1.5 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium shrink-0"
          >
            遥控搜剧
          </button>
        </div>
      ) : (
      <div className="bg-surface/60 border border-line rounded-xl px-3.5 py-2.5 mb-4 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-content font-medium">一口气看完 · 全集剧集速看</span>
            <span className="text-[11px] text-faint">免费免登录 · 720P 流畅直播 · 支持分P选集</span>
          </div>
          <form onSubmit={submitSearch} className="flex items-center gap-1.5 w-full sm:w-auto">
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜剧名速看，如 庆余年 / 狂飙 / 权游"
              className="input h-7 text-xs w-full sm:w-60"
            />
            <button type="submit" className="btn-primary btn-sm h-7 px-2.5 shrink-0">
              搜解说
            </button>
            {committedQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setCommittedQuery('');
                }}
                className="btn-ghost btn-sm h-7 px-2 shrink-0"
              >
                清除
              </button>
            )}
          </form>
        </div>

        <div className="flex flex-wrap items-center gap-1 pt-1.5 border-t border-line/60">
          <span className="text-faint mr-1 shrink-0">题材：</span>
          {RECAP_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCategory(c.id)}
              className={cn(
                'px-2 py-0.5 rounded-md transition-colors',
                category === c.id
                  ? 'bg-accent text-on-accent font-medium'
                  : 'text-muted hover:text-content hover:bg-chip'
              )}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1.5 border-t border-line/60">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-faint mr-1 shrink-0">时长：</span>
            {RECAP_DURATION_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setDuration(opt.value)}
                className={cn(
                  'px-2 py-0.5 rounded-md transition-colors',
                  duration === opt.value
                    ? 'bg-accent text-on-accent font-medium'
                    : 'text-muted hover:text-content hover:bg-chip'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-faint mr-1 shrink-0">排序：</span>
            {RECAP_SORT_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setOrder(opt.value)}
                className={cn(
                  'px-2 py-0.5 rounded-md transition-colors',
                  order === opt.value
                    ? 'bg-accent text-on-accent font-medium'
                    : 'text-muted hover:text-content hover:bg-chip'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      )}

      {query.isError && items.length === 0 ? (
        <ErrorState
          message={query.error instanceof Error ? query.error.message : '剧集速看加载失败，请稍后重试'}
          onRetry={() => void query.refetch()}
        />
      ) : query.isLoading && items.length === 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="card overflow-hidden animate-pulse">
              <div className="aspect-video bg-chip" />
              <div className="p-2.5 space-y-2">
                <div className="h-3.5 bg-chip rounded w-5/6" />
                <div className="h-3 bg-chip rounded w-1/2" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="text-center text-sm text-faint py-12">
          未找到匹配的剧集速看解说，试试放宽「时长」或换个剧名关键词
        </p>
      ) : (
        <>
          <div
            className={cn(
              'grid gap-3',
              tvActive
                ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4'
                : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4'
            )}
          >
            {items.map((item) => (
              <DramaRecapCard
                key={item.bvid}
                item={item}
                imageProxyMode={imageProxyMode}
                customImageProxy={customImageProxy}
              />
            ))}
          </div>
          {query.hasNextPage && (
            <div className="mt-5 text-center">
              <button
                type="button"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
                className="btn-ghost px-6"
              >
                {query.isFetchingNextPage ? '加载中...' : '加载更多剧集速看'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
