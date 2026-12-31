'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client-api';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { matchEpisodeIndex } from '@/lib/failover';
import { buildWatchUrl, cn } from '@/lib/utils';
import { resolveSource, useAppFields } from '@/lib/store';
import { qualityKey } from '@/lib/quality';
import { isVodEntryFailed, matchTitleCandidates } from '@/lib/source-rank';
import { useToast } from './toast';
import { QualityBadge } from './quality-badge';
import { useQualityProbe } from './use-quality-probe';
import { EmptyState, LoadingState } from './states';

interface Candidate {
  source: SourceConfig;
  result: SearchResultItem;
  ms?: number;
  ok?: boolean;
  episodes?: number;
  error?: string;
}

const candidateKey = (c: Candidate) => `${c.source.key}_${c.result.vodId}`;
const isCurrentCandidate = (c: Candidate, sourceKey: string, vodId: string) =>
  c.source.key === sourceKey && String(c.result.vodId) === String(vodId);

/**
 * 播放弹窗右侧栏内嵌「换源」面板：
 * 不遮挡左侧播放器，直接展示跨源测速、画质徽章与集数，一键直切。
 */
export function InlineSourceSwitcher({
  currentTitle,
  currentSourceKey,
  currentVodId,
  currentIndex,
  onOpenFullModal,
}: {
  currentTitle: string;
  currentSourceKey: string;
  currentVodId: string;
  currentIndex: number;
  onOpenFullModal?: () => void;
}) {
  const store = useAppFields(
    'customAPIs',
    'envSources',
    'selectedKeys',
    'yellowFilter',
  );
  const router = useRouter();
  const { toast } = useToast();

  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [phase, setPhase] = useState<'searching' | 'testing' | 'done'>('searching');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [sortBy, setSortBy] = useState<'speed' | 'quality'>('speed');
  const [retestingKey, setRetestingKey] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const retestAbortRef = useRef<AbortController | null>(null);

  const sources = useMemo(() => {
    const seen = new Set<string>();
    return store.selectedKeys
      .map((key) => resolveSource(store, key))
      .filter((s): s is SourceConfig => {
        if (!s || seen.has(s.key)) return false;
        seen.add(s.key);
        return true;
      });
  }, [store]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    (async () => {
      setPhase('searching');
      try {
        const { list } = await api.search(currentTitle, sources, store.yellowFilter, { signal: controller.signal });
        if (cancelled) return;

        const title = currentTitle.trim();
        const matched: Candidate[] = matchTitleCandidates(list, sources, title).map((c) => ({
          source: c.source,
          result: c.item!,
        }));

        setPhase('testing');
        await Promise.all(
          matched.map(async (c) => {
            const r = await api.detailSpeed(c.result.vodId, c.source, controller.signal);
            if (cancelled) return;
            c.ok = r.ok;
            c.ms = r.ms;
            c.episodes = r.detail?.episodes.length ?? 0;
            c.error = r.ok ? undefined : r.error;
          })
        );
        if (cancelled) return;
        setCandidates(matched);
        setPhase('done');
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        if (!cancelled && !aborted) {
          toast(err instanceof Error ? err.message : '换源搜索失败', 'error');
          setPhase('done');
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      retestAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTitle, store.yellowFilter, reloadNonce]);

  const { qualities, probing, progress, probe, retry } = useQualityProbe(sources);

  useEffect(() => {
    if (phase !== 'done') return;
    const targets = candidates
      .filter((c) => c.ok)
      .map((c) => ({ ...c.result, verifyPlayable: true }));
    if (targets.length > 0) probe(targets);
  }, [phase, candidates, probe]);

  const availableCount = useMemo(() => candidates.filter((c) => c.ok).length, [candidates]);

  const visibleList = useMemo(() => {
    const filtered = candidates.filter((c) => {
      if (onlyAvailable && !c.ok && !isCurrentCandidate(c, currentSourceKey, currentVodId)) {
        return false;
      }
      return true;
    });
    return [...filtered].sort((a, b) => {
      const aCur = isCurrentCandidate(a, currentSourceKey, currentVodId);
      const bCur = isCurrentCandidate(b, currentSourceKey, currentVodId);
      if (aCur !== bCur) return aCur ? -1 : 1;
      const aOk = Boolean(a.ok);
      const bOk = Boolean(b.ok);
      if (aOk !== bOk) return aOk ? -1 : 1;
      const qaEntry = qualities[qualityKey(a.source.key, a.result.vodId)];
      const qbEntry = qualities[qualityKey(b.source.key, b.result.vodId)];
      const aStreamBad = isVodEntryFailed(qaEntry);
      const bStreamBad = isVodEntryFailed(qbEntry);
      if (aStreamBad !== bStreamBad) return aStreamBad ? 1 : -1;
      if (sortBy === 'quality') {
        const qa = qaEntry?.height ?? 0;
        const qb = qbEntry?.height ?? 0;
        if (qa !== qb) return qb - qa;
      }
      const msA = a.ok ? qaEntry?.ms ?? a.ms ?? 99_999 : 99_999;
      const msB = b.ok ? qbEntry?.ms ?? b.ms ?? 99_999 : 99_999;
      return msA - msB;
    });
  }, [candidates, currentSourceKey, currentVodId, onlyAvailable, sortBy, qualities]);

  const retest = useCallback(
    async (c: Candidate) => {
      const key = candidateKey(c);
      setRetestingKey(key);
      retestAbortRef.current?.abort();
      const controller = new AbortController();
      retestAbortRef.current = controller;
      try {
        const r = await api.detailSpeed(c.result.vodId, c.source, controller.signal);
        if (controller.signal.aborted) return;
        setCandidates((prev) =>
          prev.map((x) =>
            candidateKey(x) === key
              ? { ...x, ok: r.ok, ms: r.ms, episodes: r.detail?.episodes.length ?? 0, error: r.ok ? undefined : r.error }
              : x
          )
        );
        if (r.ok) retry([c.result]);
      } finally {
        if (retestAbortRef.current === controller) {
          retestAbortRef.current = null;
          setRetestingKey('');
        }
      }
    },
    [retry]
  );

  const switchTo = useCallback(
    (c: Candidate) => {
      if (!c.episodes) {
        toast('该源无可用播放资源', 'warning');
        return;
      }
      const matched = matchEpisodeIndex(currentIndex, c.episodes);
      if (matched === null) toast(`该源只有 ${c.episodes} 集，没有第 ${currentIndex + 1} 集，将从第 1 集播放`, 'warning');
      const targetIndex = matched ?? 0;
      router.replace(
        buildWatchUrl({
          sourceKey: c.source.key,
          vodId: c.result.vodId,
          index: targetIndex,
          title: c.result.name || currentTitle,
          sourceUrl: c.source.url,
          detail: c.source.detail,
        }),
        { scroll: false }
      );
    },
    [currentIndex, currentTitle, router, toast]
  );

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 顶部精简状态 + 筛选排序 */}
      <div className="shrink-0 pb-2.5 mb-2 border-b border-line/50 space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs text-faint">
          <span className="truncate tabular-nums">
            {phase === 'searching'
              ? '全源检索中...'
              : phase === 'testing'
                ? '并发测速中...'
                : `${availableCount}/${candidates.length} 可用${
                    progress.total > 0 && progress.done < progress.total
                      ? ` · 画质 ${progress.done}/${progress.total}`
                      : ''
                  }`}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              disabled={phase !== 'done'}
              className="text-xs text-muted hover:text-accent transition-colors disabled:opacity-40"
              title="重新搜索并测速"
            >
              刷新
            </button>
            {onOpenFullModal && (
              <>
                <span className="text-line">·</span>
                <button
                  type="button"
                  onClick={onOpenFullModal}
                  className="text-xs text-muted hover:text-accent transition-colors"
                  title="展开宽屏多列对比弹窗"
                >
                  展开对比
                </button>
              </>
            )}
          </div>
        </div>

        {phase === 'done' && candidates.length > 0 && (
          <div className="flex items-center justify-between gap-1.5 text-xs">
            <div className="inline-flex rounded-md bg-chip p-0.5 border border-line/50">
              <button
                type="button"
                onClick={() => setOnlyAvailable(false)}
                className={cn(
                  'px-2 py-0.5 rounded transition-colors',
                  !onlyAvailable ? 'bg-surface-raised text-content font-medium' : 'text-muted hover:text-content'
                )}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setOnlyAvailable(true)}
                className={cn(
                  'px-2 py-0.5 rounded transition-colors',
                  onlyAvailable ? 'bg-surface-raised text-content font-medium' : 'text-muted hover:text-content'
                )}
              >
                可用
              </button>
            </div>

            <div className="inline-flex rounded-md bg-chip p-0.5 border border-line/50">
              <button
                type="button"
                onClick={() => setSortBy('speed')}
                className={cn(
                  'px-2 py-0.5 rounded transition-colors',
                  sortBy === 'speed' ? 'bg-accent/15 text-accent font-medium' : 'text-muted hover:text-content'
                )}
              >
                速度
              </button>
              <button
                type="button"
                onClick={() => setSortBy('quality')}
                className={cn(
                  'px-2 py-0.5 rounded transition-colors',
                  sortBy === 'quality' ? 'bg-accent/15 text-accent font-medium' : 'text-muted hover:text-content'
                )}
              >
                画质
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 垂直来源卡片列表 */}
      <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin pr-0.5 space-y-2">
        {phase !== 'done' ? (
          <LoadingState label={phase === 'searching' ? '搜索同名资源...' : '并发测速中...'} />
        ) : visibleList.length === 0 ? (
          <EmptyState variant="plain" title="未找到其他可用来源" />
        ) : (
          visibleList.map((c) => {
            const isCurrent = isCurrentCandidate(c, currentSourceKey, currentVodId);
            const key = candidateKey(c);
            const qKey = qualityKey(c.source.key, c.result.vodId);
            const qEntry = qualities[qKey];
            const streamBad = isVodEntryFailed(qEntry);
            const effectiveMs = qEntry?.ms ?? c.ms ?? 0;
            const canDirect = !isCurrent && Boolean(c.ok) && Boolean(c.episodes);
            const dotColor = !c.ok || streamBad
              ? 'bg-danger-solid'
              : effectiveMs > 2000
                ? 'bg-warning-solid'
                : 'bg-success-solid';
            const speedColor = !c.ok || streamBad
              ? 'text-danger'
              : effectiveMs > 2000
                ? 'text-warning'
                : 'text-success';

            return (
              <div
                key={key}
                role={canDirect ? 'button' : undefined}
                tabIndex={canDirect ? 0 : undefined}
                onClick={canDirect ? () => switchTo(c) : undefined}
                onKeyDown={
                  canDirect
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          switchTo(c);
                        }
                      }
                    : undefined
                }
                className={cn(
                  'group rounded-xl border p-2.5 transition-all',
                  isCurrent
                    ? 'border-accent/70 bg-accent/10'
                    : canDirect
                      ? 'border-line/70 bg-card hover:border-accent/60 hover:bg-hover/60 cursor-pointer'
                      : 'border-line/50 bg-card/50 opacity-75'
                )}
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={cn('w-2 h-2 rounded-full shrink-0', dotColor)} aria-hidden />
                    <span
                      className={cn(
                        'text-xs font-semibold truncate',
                        isCurrent ? 'text-accent' : 'text-content'
                      )}
                      title={c.source.name}
                    >
                      {c.source.name}
                    </span>
                  </div>
                  <div
                    className="shrink-0 flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <QualityBadge
                      entry={qualities[qKey]}
                      loading={probing[qKey]}
                      onRetry={() => retry([c.result])}
                    />
                    {isCurrent && (
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-accent/20 text-accent font-medium">
                        播放中
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 tabular-nums min-w-0 text-faint">
                    <span className={cn('font-medium', speedColor)}>
                      {!c.ok ? '测速失败' : streamBad ? '流不可播' : `${effectiveMs}ms`}
                    </span>
                    <span>·</span>
                    <span className="truncate">{c.episodes ? `${c.episodes} 集` : '无资源'}</span>
                  </div>

                  <div className="shrink-0 flex items-center gap-1">
                    {!isCurrent && c.ok && (
                      <button
                        type="button"
                        disabled={!c.episodes}
                        onClick={(e) => {
                          e.stopPropagation();
                          switchTo(c);
                        }}
                        className="px-2 py-0.5 rounded-md text-xs font-medium bg-accent/15 text-accent group-hover:bg-accent group-hover:text-white transition-colors disabled:opacity-40"
                      >
                        切换
                      </button>
                    )}
                    {!isCurrent && !c.ok && (
                      <>
                        {!!c.episodes && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              switchTo(c);
                            }}
                            className="px-1.5 py-0.5 rounded text-[11px] text-warning bg-warning/10 hover:bg-warning/20"
                          >
                            仍尝试
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={retestingKey === key}
                          onClick={(e) => {
                            e.stopPropagation();
                            void retest(c);
                          }}
                          className="px-1.5 py-0.5 rounded text-[11px] text-muted bg-chip hover:bg-hover hover:text-content disabled:opacity-50"
                        >
                          {retestingKey === key ? '重测中' : '重测'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
