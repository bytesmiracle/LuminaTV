'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client-api';
import type { SourceConfig, SearchResultItem } from '@/lib/types';
import { buildWatchUrl, cn } from '@/lib/utils';
import { useAppStore, resolveSource } from '@/lib/store';
import { qualityKey } from '@/lib/quality';
import { isVodEntryFailed } from '@/lib/source-rank';
import { useToast } from './toast';
import { Icon } from './icon';
import { SmartImage } from './smart-image';
import { EmptyState, LoadingState } from './states';
import { useFocusTrap } from './use-focus-trap';
import { QualityBadge } from './quality-badge';
import { useQualityProbe } from './use-quality-probe';

/**
 * 换源面板：跨源按标题搜索 → 匹配同名/同前缀资源 → 并发测速（详情接口耗时）→ 多列卡片网格展示，支持一键直切。
 * 切换时保留当前集数索引。
 */

interface Candidate {
  source: SourceConfig;
  result: SearchResultItem;
  ms?: number;
  ok?: boolean;
  episodes?: number;
  /** 测速失败原因：失败源至少能知道是超时、还是源站直接拒绝 */
  error?: string;
}

type SortBy = 'speed' | 'quality' | 'episodes';

/** 候选条目的稳定标识 */
const candidateKey = (c: Candidate) => `${c.source.key}_${c.result.vodId}`;

const isCurrentCandidate = (c: Candidate, sourceKey: string, vodId: string) =>
  c.source.key === sourceKey && String(c.result.vodId) === String(vodId);

export function SwitchSourceModal({
  currentTitle,
  currentSourceKey,
  currentVodId,
  currentIndex,
  onClose,
}: {
  currentTitle: string;
  currentSourceKey: string;
  currentVodId: string;
  currentIndex: number;
  onClose: () => void;
}) {
  const store = useAppStore();
  const router = useRouter();
  const { toast } = useToast();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [phase, setPhase] = useState<'searching' | 'testing' | 'done'>('searching');
  /** 顶部封面加载失败记录 */
  const [coverFailed, setCoverFailed] = useState(false);
  /** 正在单独重测的候选 key */
  const [retestingKey, setRetestingKey] = useState('');
  /** 过滤与排序状态 */
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [sortBy, setSortBy] = useState<SortBy>('speed');
  const [keyword, setKeyword] = useState('');
  /** 重测的在途请求：换片重搜/关闭面板时中止，避免卸载后 setState */
  const retestAbortRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // 打开时把焦点移入弹窗、Tab 圈闭在弹窗内、关闭后归还焦点
  useFocusTrap(true, panelRef);

  const sources = useMemo(() => {
    // selectedKeys 可能含历史残留的重复 key：按 key 去重，避免同源重复搜索/测速与 React key 撞车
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
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    (async () => {
      setPhase('searching');
      setCoverFailed(false);
      try {
        const { list } = await api.search(currentTitle, sources, store.yellowFilter, { signal: controller.signal });
        if (cancelled) return;

        // 匹配口径：优先完全同名，其次名称以标题开头
        const title = currentTitle.trim();
        const matched: Candidate[] = [];
        for (const s of sources) {
          const hits = list.filter((r) => r.sourceKey === s.key);
          const exact =
            hits.find((r) => (r.name || '').trim() === title) ??
            hits.find((r) => (r.name || '').trim().startsWith(title));
          if (exact) matched.push({ source: s, result: exact });
        }

        // 并发测速（详情接口耗时）并获取集数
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
  }, [currentTitle, store.yellowFilter]);

  const { qualities, probing, progress, probe, retry } = useQualityProbe(sources);

  // 测速完成后补探画质：只探测速成功的候选
  useEffect(() => {
    if (phase !== 'done') return;
    const targets = candidates
      .filter((c) => c.ok)
      .map((c) => ({ ...c.result, verifyPlayable: true }));
    if (targets.length > 0) probe(targets);
  }, [phase, candidates, probe]);

  const availableCount = useMemo(() => candidates.filter((c) => c.ok).length, [candidates]);

  const headerCover = useMemo(() => {
    const cur = candidates.find((c) => isCurrentCandidate(c, currentSourceKey, currentVodId) && c.result.pic);
    return cur?.result.pic ?? candidates.find((c) => c.result.pic)?.result.pic ?? '';
  }, [candidates, currentSourceKey, currentVodId]);

  const visibleList = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    const filtered = candidates.filter((c) => {
      if (onlyAvailable && !c.ok && !isCurrentCandidate(c, currentSourceKey, currentVodId)) {
        return false;
      }
      if (q) {
        const hay = `${c.source.name} ${c.result.remarks ?? ''} ${c.result.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      const aCurrent = isCurrentCandidate(a, currentSourceKey, currentVodId);
      const bCurrent = isCurrentCandidate(b, currentSourceKey, currentVodId);
      if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;

      // 可用源始终排在失败源之前
      const aOk = Boolean(a.ok);
      const bOk = Boolean(b.ok);
      if (aOk !== bOk) return aOk ? -1 : 1;

      const qaEntry = qualities[qualityKey(a.source.key, a.result.vodId)];
      const qbEntry = qualities[qualityKey(b.source.key, b.result.vodId)];
      const aBad = isVodEntryFailed(qaEntry);
      const bBad = isVodEntryFailed(qbEntry);
      if (aBad !== bBad) return aBad ? 1 : -1;

      if (sortBy === 'quality') {
        const qa = qaEntry?.height ?? 0;
        const qb = qbEntry?.height ?? 0;
        if (qa !== qb) return qb - qa;
      } else if (sortBy === 'episodes') {
        const ea = a.episodes ?? 0;
        const eb = b.episodes ?? 0;
        if (ea !== eb) return eb - ea;
      }

      const msA = a.ok ? qaEntry?.ms ?? a.ms ?? 99_999 : 99_999;
      const msB = b.ok ? qbEntry?.ms ?? b.ms ?? 99_999 : 99_999;
      return msA - msB;
    });
  }, [candidates, currentSourceKey, currentVodId, onlyAvailable, keyword, sortBy, qualities]);

  const retest = async (c: Candidate) => {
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
  };

  const switchTo = (c: Candidate) => {
    if (!c.episodes) {
      toast('该源无可用播放资源', 'warning');
      return;
    }
    const targetIndex = currentIndex < c.episodes ? currentIndex : 0;
    onClose();
    router.push(
      buildWatchUrl({
        sourceKey: c.source.key,
        vodId: c.result.vodId,
        index: targetIndex,
        title: c.result.name || currentTitle,
        sourceUrl: c.source.url,
        detail: c.source.detail,
      })
    );
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm sm:py-8 sm:px-4 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="bg-surface-raised border border-line/60 rounded-t-2xl sm:rounded-2xl w-full max-w-4xl shadow-2xl pb-[calc(1rem_+_env(safe-area-inset-bottom))] sm:pb-0 max-h-[92vh] sm:max-h-[84vh] flex flex-col overflow-hidden animate-slide-up outline-none"
        role="dialog"
        aria-modal="true"
        aria-label={`换源：${currentTitle}`}
      >
        <div className="sm:hidden mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-line" aria-hidden />

        {/* 顶部标题区：封面缩略图 + 片名 + 探测状态 + 关闭按钮 */}
        <div className="shrink-0 px-5 pt-4 pb-3.5 border-b border-line/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="shrink-0 w-10 h-14 rounded-lg overflow-hidden bg-chip border border-line/50 hidden sm:flex items-center justify-center">
              {headerCover && !coverFailed ? (
                <SmartImage
                  url={headerCover}
                  mode={store.imageProxyMode}
                  customProxy={store.customImageProxy}
                  alt={currentTitle}
                  className="w-full h-full object-cover"
                  onExhausted={() => setCoverFailed(true)}
                />
              ) : (
                <Icon name="link" className="w-4 h-4 text-faint" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-base sm:text-lg font-semibold text-content truncate" title={currentTitle}>
                  切换资源 · {currentTitle}
                </h2>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-faint">
                <span>
                  {phase === 'searching'
                    ? '正在全源检索同名资源...'
                    : phase === 'testing'
                      ? '正在并发测速与获取集数...'
                      : `共 ${candidates.length} 个来源 · ${availableCount} 个可用`}
                </span>
                {phase === 'done' && progress.total > 0 && (
                  <span className="tabular-nums">
                    {progress.done < progress.total
                      ? `· 画质探测中 ${progress.done}/${progress.total}`
                      : progress.known > 0
                        ? `· 已识别画质 ${progress.known}/${progress.total}`
                        : '· 源站未提供分辨率'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="shrink-0 p-1.5 rounded-lg text-muted hover:text-content hover:bg-hover transition-colors"
            onClick={onClose}
            aria-label="关闭"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* 筛选与排序工具栏：全部/仅看可用 + 排序方式 + 快捷搜索 */}
        {phase === 'done' && candidates.length > 0 && (
          <div className="shrink-0 px-5 py-2.5 border-b border-line/40 bg-card/40 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="inline-flex rounded-lg bg-chip p-0.5 border border-line/50 text-xs">
                <button
                  type="button"
                  className={cn(
                    'px-2.5 py-1 rounded-md transition-colors',
                    !onlyAvailable ? 'bg-surface-raised text-content font-medium shadow-sm' : 'text-muted hover:text-content'
                  )}
                  onClick={() => setOnlyAvailable(false)}
                >
                  全部 ({candidates.length})
                </button>
                <button
                  type="button"
                  className={cn(
                    'px-2.5 py-1 rounded-md transition-colors',
                    onlyAvailable ? 'bg-surface-raised text-content font-medium shadow-sm' : 'text-muted hover:text-content'
                  )}
                  onClick={() => setOnlyAvailable(true)}
                >
                  仅看可用 ({availableCount})
                </button>
              </div>

              <div className="inline-flex rounded-lg bg-chip p-0.5 border border-line/50 text-xs">
                {(
                  [
                    ['speed', '速度优先'],
                    ['quality', '画质优先'],
                    ['episodes', '集数最多'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={cn(
                      'px-2.5 py-1 rounded-md transition-colors',
                      sortBy === key ? 'bg-accent/15 text-accent font-medium' : 'text-muted hover:text-content'
                    )}
                    onClick={() => setSortBy(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {candidates.length > 6 && (
              <div className="relative w-full sm:w-44">
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="筛选来源名称..."
                  className="w-full h-7 pl-2.5 pr-7 rounded-lg bg-chip border border-line/60 text-xs text-content placeholder:text-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus:border-accent/60"
                />
                {keyword && (
                  <button
                    type="button"
                    onClick={() => setKeyword('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-faint hover:text-content p-0.5"
                    aria-label="清空筛选"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 主体多列卡片网格：纯纵向滚动，彻底告别横向滚动条 */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain overflow-x-hidden p-5 scrollbar-thin">
          {phase !== 'done' ? (
            <LoadingState label={phase === 'searching' ? '搜索各资源中...' : '并发测速中...'} />
          ) : candidates.length === 0 ? (
            <EmptyState variant="plain" title="其他点播源未找到同名资源" />
          ) : visibleList.length === 0 ? (
            <EmptyState variant="plain" title="当前筛选条件下暂无匹配来源" />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {visibleList.map((c) => {
                const isCurrent = isCurrentCandidate(c, currentSourceKey, currentVodId);
                const key = candidateKey(c);
                const qKey = qualityKey(c.source.key, c.result.vodId);
                const canDirectSwitch = !isCurrent && Boolean(c.ok) && Boolean(c.episodes);
                const speedColor = !c.ok
                  ? 'text-danger'
                  : (c.ms ?? 0) > 2000
                    ? 'text-warning'
                    : 'text-success';
                const dotColor = !c.ok
                  ? 'bg-danger-solid'
                  : (c.ms ?? 0) > 2000
                    ? 'bg-warning-solid'
                    : 'bg-success-solid';

                return (
                  <div
                    key={key}
                    role={canDirectSwitch ? 'button' : undefined}
                    tabIndex={canDirectSwitch ? 0 : undefined}
                    onClick={canDirectSwitch ? () => switchTo(c) : undefined}
                    onKeyDown={
                      canDirectSwitch
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              switchTo(c);
                            }
                          }
                        : undefined
                    }
                    className={cn(
                      'group relative flex flex-col justify-between gap-2.5 rounded-xl border p-3.5 transition-all',
                      isCurrent
                        ? 'border-accent/70 bg-accent/10 shadow-sm'
                        : canDirectSwitch
                          ? 'border-line/70 bg-card hover:border-accent/60 hover:bg-hover/70 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50'
                          : 'border-line/50 bg-card/60 opacity-80'
                    )}
                  >
                    {/* 第一行：源名称 + 画质徽章 + 当前态 */}
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={cn('w-2 h-2 rounded-full shrink-0', dotColor)}
                            aria-hidden
                          />
                          <h3
                            className={cn(
                              'text-sm font-semibold truncate',
                              isCurrent ? 'text-accent' : 'text-content'
                            )}
                            title={c.source.name}
                          >
                            {c.source.name}
                          </h3>
                        </div>
                        {c.result.remarks && (
                          <p
                            className="mt-0.5 pl-3.5 text-[11px] text-faint truncate"
                            title={c.result.remarks}
                          >
                            {c.result.remarks}
                          </p>
                        )}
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
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-accent/20 text-accent">
                            播放中
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 第二行：速度 / 集数 + 操作按钮 */}
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-line/40">
                      <div className="flex items-center gap-2.5 text-xs tabular-nums min-w-0">
                        <span className={cn('font-medium', speedColor)}>
                          {c.ok ? `${c.ms}ms` : '测速失败'}
                        </span>
                        <span className="text-line">·</span>
                        <span className="text-muted truncate">
                          {c.episodes ? `${c.episodes} 集` : '无资源'}
                        </span>
                      </div>

                      <div className="shrink-0 flex items-center gap-1.5">
                        {isCurrent ? (
                          <span className="text-[11px] text-accent/90 font-medium">当前源</span>
                        ) : c.ok ? (
                          <button
                            type="button"
                            disabled={!c.episodes}
                            onClick={(e) => {
                              e.stopPropagation();
                              switchTo(c);
                            }}
                            className="px-2.5 py-1 rounded-md text-xs font-medium bg-accent/15 text-accent group-hover:bg-accent group-hover:text-white transition-colors disabled:opacity-40"
                          >
                            切换
                          </button>
                        ) : (
                          <>
                            {!!c.episodes && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  switchTo(c);
                                }}
                                className="px-2 py-1 rounded-md text-[11px] text-warning bg-warning/10 hover:bg-warning/20 transition-colors"
                                title="测速未通过，但已拿到剧集列表，可尝试播放"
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
                              className="px-2 py-1 rounded-md text-[11px] text-muted bg-chip hover:bg-hover hover:text-content transition-colors disabled:opacity-50"
                            >
                              {retestingKey === key ? '重测中...' : '重测'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {!c.ok && c.error && (
                      <p className="text-[11px] text-faint/90 truncate -mt-1" title={c.error}>
                        原因：{c.error}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
