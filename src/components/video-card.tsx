'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { qualityKey } from '@/lib/quality';
import { compactRemarks, formatRemarks, inferGroupRemarks } from '@/lib/remarks';
import { isVodEntryFailed, pickFastestPlayableCandidate, rankVodItems } from '@/lib/source-rank';
import { cn } from '@/lib/utils';
import { SmartImage } from './smart-image';
import { QualityBadge } from './quality-badge';
import { useQualityProbe } from './use-quality-probe';
import { useInView } from './use-in-view';
import { useWatchlistStore } from '@/lib/watchlist';

// —— 跨源同名聚合 ——

export interface AggregatedGroup {
  key: string;
  name: string;
  year?: string;
  typeName?: string;
  pic?: string;
  remarks?: string;
  items: SearchResultItem[];
}

function normalizeTitleKey(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s*[\[(（【](?:hd|tc|ts|bd|4k|2k|1080p|720p|蓝光|超清|高清|抢先版|枪版|国语|中字)[\])）】]\s*$/gi, '')
    .replace(/[\s:：·・\-_—'",.!?！？/]+/g, '');
}

function dedupeItems(items: SearchResultItem[]): SearchResultItem[] {
  const seen = new Set<string>();
  const out: SearchResultItem[] = [];
  for (const item of items) {
    const normSrc = (item.sourceUrl || item.sourceKey || '').trim().toLowerCase().replace(/\/+$/, '');
    const idKey = `${normSrc}|${item.vodId}`;
    if (seen.has(idKey)) continue;
    seen.add(idKey);
    out.push(item);
  }
  return out;
}

function buildGroup(name: string, year: string | undefined, rawItems: SearchResultItem[]): AggregatedGroup {
  const items = dedupeItems(rawItems);
  return {
    key: `${name}|${year ?? ''}|${items.map((i) => `${i.sourceKey}_${i.vodId}`).join(',')}`,
    name,
    year,
    typeName: items.find((i) => i.typeName)?.typeName,
    pic: items.find((i) => i.pic)?.pic,
    // 同一部剧各源文案详略不同（「全34集」/「完结」/「更新至34集」），推到统一结论，
    // 否则同一部剧的来源列表会看起来状态各异
    remarks: inferGroupRemarks(items.map((i) => i.remarks)),
    items,
  };
}

/**
 * 把扁平的跨源搜索结果按「同名影片」智能去重聚合：
 * - 归一化片名（全半角、空格、常见标点与尾部画质标签）避免重复卡片；
 * - 卡片内按「源 URL + vodId」去重（预置源与订阅源同站不重复出现）；
 * - 无年份条目与单源离群错标年份自动并入主年份组，真正的同名翻拍仍按年份保留独立卡片。
 */
export function aggregateResults(list: SearchResultItem[]): AggregatedGroup[] {
  const byTitleKey = new Map<string, { displayName: string; items: SearchResultItem[] }>();
  for (const item of list) {
    const rawName = (item.name || '').trim();
    if (!rawName) continue;
    const key = normalizeTitleKey(rawName) || rawName;
    const bucket = byTitleKey.get(key);
    if (!bucket) {
      byTitleKey.set(key, { displayName: rawName, items: [item] });
    } else {
      bucket.items.push(item);
      // 优先选择不含多余括号/空格的简洁片名作为展示名
      if (rawName.length < bucket.displayName.length) {
        bucket.displayName = rawName;
      }
    }
  }

  const groups: AggregatedGroup[] = [];
  for (const { displayName, items } of byTitleKey.values()) {
    const deduped = dedupeItems(items);
    const byYear = new Map<string, SearchResultItem[]>();
    const noYear: SearchResultItem[] = [];
    for (const it of deduped) {
      const y = (it.year || '').trim();
      if (/^\d{4}$/.test(y)) {
        if (!byYear.has(y)) byYear.set(y, []);
        byYear.get(y)!.push(it);
      } else {
        noYear.push(it);
      }
    }

    if (byYear.size === 0) {
      groups.push(buildGroup(displayName, undefined, noYear));
      continue;
    }

    // 按该年份拥有的源数量降序排列，找出主年份组
    const yearEntries = [...byYear.entries()].sort((a, b) => b[1].length - a[1].length);
    const [primaryYear, primaryItems] = yearEntries[0];

    // 无年份条目直接并入主年份组，避免出现一张无年份重复卡
    const mergedPrimary = [...primaryItems, ...noYear];
    const keptOtherYears: Array<[string, SearchResultItem[]]> = [];

    for (let i = 1; i < yearEntries.length; i++) {
      const [y, listForY] = yearEntries[i];
      // 若主组有 ≥ 3 个源，而其他年份只有 1 个源（常见于采集站误填入库年份），自动合并进主组去重
      if (primaryItems.length >= 3 && listForY.length === 1) {
        mergedPrimary.push(...listForY);
      } else {
        keptOtherYears.push([y, listForY]);
      }
    }

    groups.push(buildGroup(displayName, primaryYear, mergedPrimary));
    for (const [y, listForY] of keptOtherYears) {
      groups.push(buildGroup(displayName, y, listForY));
    }
  }
  return groups;
}

/**
 * 聚合影片卡片：
 * - 单源：点击直接打开该源详情（与旧体验一致）；
 * - 多源：显示「N 个来源」徽章，点击展开各源列表，选择具体源后打开详情。
 */
export function AggregatedCard({
  group,
  onOpen,
  sources,
}: {
  group: AggregatedGroup;
  onOpen: (item: SearchResultItem) => void;
  /** 完整源配置：探测画质需要 source.url / source.detail，搜索结果里只带 sourceUrl */
  sources?: SourceConfig[];
}) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const originalCover = useAppStore((s) => s.coverAspect === 'original');
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const [imgFailed, setImgFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fastProbing, setFastProbing] = useState(false);
  const fastAbortRef = useRef<AbortController | null>(null);
  const showImg = !!group.pic && !imgFailed;

  const multi = group.items.length > 1;
  const adult = useMemo(() => group.items.some((i) => i.isAdult), [group.items]);

  const { qualities, probing, progress, prime, probe, probeQueued, retry } = useQualityProbe(sources);

  useEffect(() => {
    return () => fastAbortRef.current?.abort();
  }, []);

  // 收起态就要有结论：先读缓存（展开时才真正探测）。
  // 依赖 group.key 而不是 items 数组——搜索页每次重渲染都会重建分组对象，
  // 用数组做依赖会让这个 effect 每帧触发，进而 setState 死循环。
  useEffect(() => {
    prime(group.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.key]);

  // 单源卡片没有「展开」这一步：进入视口 500ms 后交给全局队列（并发 2），
  // 首屏能先亮，又不会把一屏十几张卡同时打向源站
  const { ref: inViewRef, inView } = useInView<HTMLDivElement>(!multi);
  useEffect(() => {
    if (!multi && inView) probeQueued(group.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multi, inView, group.key]);

  const activate = () => {
    if (multi) {
      const next = !expanded;
      setExpanded(next);
      if (next) probe(group.items);
    } else {
      onOpen(group.items[0]);
    }
  };

  const singleItem = multi ? undefined : group.items[0];
  const singleKey = singleItem ? qualityKey(singleItem.sourceKey, singleItem.vodId) : undefined;

  // 展开面板与「最快播」共享排序规则：实测可播 + 高画质 + 低延迟优先，失败/不可播源一律沉底
  const heightOf = (item: SearchResultItem) => {
    const entry = qualities[qualityKey(item.sourceKey, item.vodId)];
    return entry && !isVodEntryFailed(entry) ? (entry.height ?? 0) : 0;
  };
  const sortedItems = useMemo(
    () => rankVodItems(group.items, qualities, sourceHealth),
    [group.items, qualities, sourceHealth]
  );

  const handleFastPlay = async () => {
    if (fastProbing || sortedItems.length === 0) return;
    const top = sortedItems[0];
    const topEntry = qualities[qualityKey(top.sourceKey, top.vodId)];
    // 若首选源已实测确认流可播，零等待直接打开
    if (topEntry && !isVodEntryFailed(topEntry) && topEntry.playable === true) {
      onOpen(top);
      return;
    }

    const candidates = sortedItems
      .map((item) => {
        const source =
          sources?.find((s) => s.key === item.sourceKey) ??
          (item.sourceUrl
            ? ({ key: item.sourceKey, name: item.sourceName, url: item.sourceUrl } as SourceConfig)
            : undefined);
        return source ? { source, vodId: item.vodId, item } : undefined;
      })
      .filter((c): c is NonNullable<typeof c> => Boolean(c));

    if (candidates.length === 0) {
      onOpen(top);
      return;
    }

    fastAbortRef.current?.abort();
    const controller = new AbortController();
    fastAbortRef.current = controller;
    setFastProbing(true);
    try {
      const { winner } = await pickFastestPlayableCandidate(candidates, {
        qualities,
        sourceHealth,
        probeStream: api.qualityProbeStream,
        onEntries: (entries) => {
          useAppStore.getState().setQuality(entries);
          prime(group.items);
        },
        timeoutMs: 4500,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      onOpen(winner?.item ?? sortedItems[0]);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      onOpen(sortedItems[0]);
    } finally {
      if (fastAbortRef.current === controller) fastAbortRef.current = null;
      setFastProbing(false);
    }
  };
  const isSaved = useWatchlistStore((s) => s.items.some((i) => i.title === group.name));
  const toggleWatchlist = useWatchlistStore((s) => s.toggle);
  const bestHeight = sortedItems.reduce((max, item) => Math.max(max, heightOf(item)), 0);
  // 并列最高时只强调排在第一的那一行：三个源里框两个等于没有推荐
  const firstBest = sortedItems.find((item) => bestHeight > 0 && heightOf(item) === bestHeight);
  const bestKey = firstBest ? qualityKey(firstBest.sourceKey, firstBest.vodId) : undefined;
  // 各源集数一致时（常见：同剧多源同步更新）只在表头说一次，逐行不再重复
  const remarksList = sortedItems.map((item) => compactRemarks(item.remarks));
  const sharedRemarks =
    remarksList.length > 0 && remarksList.every((label) => label && label === remarksList[0])
      ? remarksList[0]
      : undefined;

  return (
    <div
      ref={inViewRef}
      className={cn('card', !multi && 'hover:scale-[1.02] hover:shadow-md', multi && expanded && 'ring-1 ring-accent/40')}
    >
      {/* 不用 h-full：展开面板需要撑高卡片，等高裁切会让面板不可见 */}
      <div
        className="flex h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
        role="button"
        tabIndex={0}
        data-tv-focus="1"
        aria-expanded={multi ? expanded : undefined}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        }}
      >
        {showImg ? (
          <div className={cn('relative flex-shrink-0 w-[105px] h-[158px] sm:w-[120px] sm:h-[180px]', originalCover ? 'bg-black/45' : 'bg-chip')}>
            <SmartImage
              url={group.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={group.name}
              className={originalCover ? 'absolute inset-0 h-full w-full object-contain' : 'absolute inset-0 h-full w-full object-cover'}
              onExhausted={() => setImgFailed(true)}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent" />
            {multi && (
              <span className="absolute top-1.5 left-1.5 tag bg-black/70 text-accent font-medium">
                {group.items.length} 源
              </span>
            )}
          </div>
        ) : (
          <div className="relative flex-shrink-0 w-[105px] h-[158px] sm:w-[120px] sm:h-[180px] bg-chip flex items-center justify-center">
            <svg className="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16m10-16v16M3 6a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm8 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6z" />
            </svg>
            {multi && (
              <span className="absolute top-1.5 left-1.5 tag bg-black/70 text-accent font-medium">
                {group.items.length} 源
              </span>
            )}
          </div>
        )}

        <div className="p-2.5 flex flex-col flex-grow min-w-0">
          <div className="flex-grow">
            <h3 className="font-semibold text-sm text-content mb-1.5 line-clamp-2" title={group.name}>
              {group.name}
            </h3>
            <div className="flex flex-wrap gap-1 mb-1.5">
              {group.typeName && <span className="tag bg-accent/15 text-accent">{group.typeName}</span>}
              {group.year && <span className="tag bg-purple-500/15 text-purple-600 dark:text-purple-300">{group.year}</span>}
              {adult && <span className="tag bg-pink-500/15 text-pink-600 dark:text-pink-400">(18+)</span>}
              {/* 单源卡片没有展开列表，画质只能在这里露出；失败态可点重试 */}
              {singleKey && (
                <QualityBadge
                  entry={qualities[singleKey]}
                  loading={probing[singleKey]}
                  onRetry={singleItem ? () => retry([singleItem]) : undefined}
                />
              )}
            </div>
            <p className="text-xs text-muted line-clamp-2 mb-2">{group.remarks || '暂无介绍'}</p>
          </div>
          <div className="flex items-center justify-between gap-1.5 mt-auto pt-1.5 border-t border-line">
            <span className="tag bg-chip text-muted truncate max-w-[45%]">
              {multi ? `${group.items.length} 个来源` : group.items[0].sourceName}
            </span>
            <span className="flex items-center gap-1 shrink-0">
              {multi && sortedItems[0] && (
                <button
                  type="button"
                  disabled={fastProbing}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleFastPlay();
                  }}
                  title={`实测并打开最快可播源（当前优选：${sortedItems[0].sourceName}）`}
                  className="tap whitespace-nowrap inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-75 transition-colors"
                >
                  {fastProbing ? '⚡ 测速中…' : '⚡ 最快播'}
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleWatchlist({
                    title: group.name,
                    cover: group.pic,
                    year: group.year,
                    typeName: group.typeName,
                  });
                }}
                aria-label={isSaved ? '移出追剧收藏' : '加入追剧收藏'}
                title={isSaved ? '已收藏，点击取消' : '加入追剧收藏'}
                className={cn(
                  'tap inline-flex items-center justify-center p-1 rounded-md transition-colors',
                  isSaved ? 'text-amber-400' : 'text-faint hover:text-amber-400'
                )}
              >
                <svg className="w-3.5 h-3.5" fill={isSaved ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
                </svg>
              </button>
              {multi && (
                <>
                  {/* 收起态先给结论：最高画质比「N 个来源」更影响要不要点开 */}
                  {progress.best && (
                    <span
                      className="tag bg-accent/15 text-accent font-medium"
                      title={
                        progress.known < progress.total
                          ? `已探到 / 实测的最高画质（${progress.known}/${progress.total} 个来源已有结论）`
                          : '已探到 / 实测的最高画质'
                      }
                    >
                      {progress.best}
                    </span>
                  )}
                  <svg
                    className={cn('w-4 h-4 text-faint transition-transform', expanded && 'rotate-180')}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    aria-hidden
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </>
              )}
            </span>
          </div>
        </div>
      </div>

      {multi && expanded && (
        <div className="border-t border-line p-2.5 animate-fade-in">
          <div className="flex items-baseline justify-between gap-2 mb-1.5">
            <p className="text-[11px] text-faint">
              选择来源
              {sharedRemarks ? ` · 均 ${sharedRemarks}` : ''}
            </p>
            {progress.total > 0 &&
              (progress.done < progress.total ? (
                <p className="text-[11px] text-faint tabular-nums">
                  探测中 {progress.done}/{progress.total}
                </p>
              ) : (
                // 探完后「3/3」已经没有信息量，换成用户真正要的结论
                <p className="text-[11px] text-accent tabular-nums">
                  {progress.best ? `最高 ${progress.best}` : '未能探到画质'}
                  {progress.failed > 0 ? ` · ${progress.failed} 源未探到` : ''}
                </p>
              ))}
          </div>
          {/*
            单列全宽行：两列在卡片实际宽度（约 330px）下每列只剩 148px，
            源名必截断，且源数为奇数时必然留半行空。一行内「源名 / 画质 / 集数 / 播放」
            四段排开，信息密度更高也更容易纵向扫读。
          */}
          <div className="flex flex-col gap-1.5">
            {sortedItems.map((item) => {
              const itemKey = qualityKey(item.sourceKey, item.vodId);
              const entry = qualities[itemKey];
              const failedStream = entry?.playable === false && !entry.error;
              const label = compactRemarks(item.remarks);
              const isBest = itemKey === bestKey;
              const ms = entry?.ms ?? sourceHealth[item.sourceKey]?.ms;
              const speedColor =
                ms == null
                  ? ''
                  : ms < 1000
                    ? 'text-success bg-success/15'
                    : ms < 2500
                      ? 'text-warning bg-warning/15'
                      : 'text-danger bg-danger/15';
              return (
                <div
                  key={`${item.sourceKey}_${item.vodId}`}
                  role="button"
                  tabIndex={0}
                  className={cn(
                    'group flex w-full min-w-0 items-center gap-2 rounded-lg border px-2.5 py-2',
                    'text-xs transition-colors cursor-pointer',
                    'bg-chip hover:border-accent hover:bg-accent/10',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50',
                    isBest ? 'border-accent/50' : 'border-line',
                    item.isAdult && 'border-pink-500/30'
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(item);
                  }}
                  onKeyDown={(e) => {
                    // 不拦冒泡会连带触发整卡的 activate（外层 div 也在监听 Enter/Space）
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    e.stopPropagation();
                    onOpen(item);
                  }}
                  aria-label={`使用 ${item.sourceName} 播放${label && !sharedRemarks ? `，${label}` : ''}`}
                >
                  <span className="font-medium text-content truncate flex-1 min-w-0">{item.sourceName}</span>
                  {ms != null && (
                    <span
                      className={cn(
                        'shrink-0 px-1 py-0.5 rounded text-[11px] font-mono tabular-nums leading-none',
                        speedColor
                      )}
                      title={`最近搜索响应耗时 ${ms}ms`}
                    >
                      {ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`}
                    </span>
                  )}
                  <QualityBadge
                    entry={entry}
                    loading={probing[itemKey]}
                    onRetry={() => retry([item])}
                    // 定宽 + 等宽数字：三行的 360P / 540P / 1080P 左缘对齐，不随字符数抖动
                    className="min-w-[3.25rem] justify-center tabular-nums"
                  />
                  {failedStream && (
                    <span className="shrink-0 text-[11px] text-danger bg-danger/10 px-1.5 py-0.5 rounded">
                      流异常
                    </span>
                  )}
                  {/* 集数一致时已提到表头，逐行不再重复 */}
                  {!sharedRemarks && label && (
                    <span className="text-faint shrink-0 tabular-nums">{label}</span>
                  )}
                  <svg
                    className="w-3.5 h-3.5 text-accent shrink-0 transition-transform group-hover:translate-x-0.5"
                    fill="currentColor"
                    viewBox="0 0 24 24"
                    aria-hidden
                  >
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** 影片卡片：封面加载失败时逐级降级到占位图（未聚合的单一结果使用） */
export function VideoCard({ item, onClick }: { item: SearchResultItem; onClick: () => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const originalCover = useAppStore((s) => s.coverAspect === 'original');
  const [imgFailed, setImgFailed] = useState(false);
  const showImg = !!item.pic && !imgFailed;

  return (
    <div
      className="card cursor-pointer hover:scale-[1.02] hover:shadow-md h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          // 阻止空格触发页面滚动（AggregatedCard 已是此写法，此处对齐）
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className="flex h-full">
        {showImg ? (
          <div className={cn('relative flex-shrink-0 w-[105px] h-[158px] sm:w-[120px] sm:h-[180px]', originalCover ? 'bg-black/45' : 'bg-chip')}>
            <SmartImage
              url={item.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt={item.name}
              className={originalCover ? 'h-full w-full object-contain' : 'h-full w-full object-cover'}
              onExhausted={() => setImgFailed(true)}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent" />
          </div>
        ) : (
          <div className="flex-shrink-0 w-[105px] h-[158px] sm:w-[120px] sm:h-[180px] bg-chip flex items-center justify-center">
            <svg className="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16m10-16v16M3 6a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm8 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6z" />
            </svg>
          </div>
        )}

        <div className="p-2.5 flex flex-col flex-grow min-w-0">
          <div className="flex-grow">
            <h3 className="font-semibold text-sm text-content mb-1.5 line-clamp-2" title={item.name}>
              {item.name}
            </h3>
            <div className="flex flex-wrap gap-1 mb-1.5">
              {item.typeName && <span className="tag bg-accent/15 text-accent">{item.typeName}</span>}
              {item.year && <span className="tag bg-purple-500/15 text-purple-600 dark:text-purple-300">{item.year}</span>}
            </div>
            <p className="text-xs text-muted line-clamp-2 mb-2">{formatRemarks(item.remarks) || '暂无介绍'}</p>
          </div>
          <div className="flex items-center justify-between mt-auto pt-1.5 border-t border-line">
            <span className="tag bg-chip text-muted truncate max-w-[80%]">{item.sourceName}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 豆瓣推荐卡片（无来源徽章，点击直接搜索，支持一键收藏追剧） */
export function DoubanCard({ item, onClick }: { item: { title: string; cover: string; rating?: string }; onClick: () => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const originalCover = useAppStore((s) => s.coverAspect === 'original');
  const isSaved = useWatchlistStore((s) => s.items.some((i) => i.title === item.title));
  const toggleWatchlist = useWatchlistStore((s) => s.toggle);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [item.cover]);

  return (
    <div
      className="group card cursor-pointer hover:scale-[1.03] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          // 阻止空格触发页面滚动（AggregatedCard 已是此写法，此处对齐）
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className={cn('relative aspect-[2/3]', originalCover ? 'bg-black/45' : 'bg-chip')}>
        {item.cover && !imgFailed ? (
          <SmartImage
            url={item.cover}
            mode={imageProxyMode}
            customProxy={customImageProxy}
            alt={item.title}
            className={originalCover ? 'w-full h-full object-contain' : 'w-full h-full object-cover'}
            onExhausted={() => setImgFailed(true)}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-chip">
            <svg className="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16m10-16v16M3 6a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm8 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6z" />
            </svg>
          </div>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleWatchlist({ title: item.title, cover: item.cover, rating: item.rating });
          }}
          aria-label={isSaved ? '移出追剧收藏' : '加入追剧收藏'}
          title={isSaved ? '已收藏，点击取消' : '加入追剧收藏'}
          className={cn(
            'tap inline-flex items-center justify-center absolute top-1.5 left-1.5 p-1.5 sm:p-1 rounded-lg bg-black/55 backdrop-blur-sm transition-[opacity,color]',
            isSaved
              ? 'text-amber-400 opacity-100'
              : 'text-white/85 touch-reveal hover:text-amber-300'
          )}
        >
          <svg className="w-3.5 h-3.5" fill={isSaved ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z" />
          </svg>
        </button>
        {item.rating && (
          <span className={cn('absolute top-1.5 right-1.5 tag bg-black/70 text-rating font-medium')}>
            ★ {item.rating}
          </span>
        )}
      </div>
      <div className="p-2">
        <div className="text-xs font-medium text-content truncate" title={item.title}>
          {item.title}
        </div>
      </div>
    </div>
  );
}
