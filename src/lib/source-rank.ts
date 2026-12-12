import { isQualityEntryFresh, qualityKey } from './quality';
import type { SourceHealthEntry } from './store';
import type {
  QualityEntry,
  QualityProbeItem,
  QualityProbeResult,
  SearchResultItem,
  SourceConfig,
} from './types';

/** 探测结果或播放记录判定为失败/不可播 */
export function isVodEntryFailed(entry?: QualityEntry | Pick<QualityProbeResult, 'error' | 'playable'>): boolean {
  return Boolean(entry?.error) || entry?.playable === false;
}

/** 从缓存探测结果或源站测速记录提取用于排序的延迟（ms） */
export function vodLatencyMs(
  sourceKey: string,
  vodId: string,
  qualities: Record<string, QualityEntry>,
  sourceHealth: Record<string, SourceHealthEntry>
): number {
  const q = qualities[qualityKey(sourceKey, vodId)];
  if (typeof q?.ms === 'number' && q.ms > 0) return q.ms;
  const h = sourceHealth[sourceKey];
  if (h?.ok && typeof h.ms === 'number' && h.ms > 0) return h.ms;
  return 99_999;
}

/**
 * 计算候选源排序层级（越大越靠前）：
 * 4: 已确认真实流可播 + 已知画质
 * 3: 已确认真实流可播（单码率/未知分辨率）
 * 2: 已探测通过 + 已知画质
 * 1: 已探测通过（未知分辨率）
 * 0: 未探测且源站健康
 * -1: 未探测且源站不健康
 * -2: 探测失败或实测不可播（强制沉底）
 */
export function vodRankTier(entry: QualityEntry | undefined, health: SourceHealthEntry | undefined): number {
  if (entry) {
    if (isVodEntryFailed(entry)) return -2;
    const hasHeight = (entry.height ?? 0) > 0;
    if (entry.playable === true) return hasHeight ? 4 : 3;
    return hasHeight ? 2 : 1;
  }
  return health?.ok === false ? -1 : 0;
}

function freshEntry(entry: QualityEntry | undefined, now: number): QualityEntry | undefined {
  return entry && isQualityEntryFresh(entry, now) ? entry : undefined;
}

/** 多源搜索结果排序：优先真实可播与高画质，再按低延迟升序，坏源一律沉底 */
export function rankVodItems(
  items: SearchResultItem[],
  qualities: Record<string, QualityEntry>,
  sourceHealth: Record<string, SourceHealthEntry>,
  now = Date.now()
): SearchResultItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const qa = freshEntry(qualities[qualityKey(a.item.sourceKey, a.item.vodId)], now);
      const qb = freshEntry(qualities[qualityKey(b.item.sourceKey, b.item.vodId)], now);
      const ta = vodRankTier(qa, sourceHealth[a.item.sourceKey]);
      const tb = vodRankTier(qb, sourceHealth[b.item.sourceKey]);
      if (ta !== tb) return tb - ta;

      const ha = qa?.height ?? 0;
      const hb = qb?.height ?? 0;
      if (ha !== hb) return hb - ha;

      const la = vodLatencyMs(a.item.sourceKey, a.item.vodId, qualities, sourceHealth);
      const lb = vodLatencyMs(b.item.sourceKey, b.item.vodId, qualities, sourceHealth);
      if (la !== lb) return la - lb;

      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

export interface VodSourceCandidate {
  source: SourceConfig;
  vodId: string;
  item?: SearchResultItem;
}

/** 按片名在多源搜索结果中挑出同片候选（精确匹配优先，其次前缀匹配） */
export function matchTitleCandidates(
  list: SearchResultItem[],
  sources: SourceConfig[],
  targetTitle: string,
  excludeSourceKeys?: Set<string>
): VodSourceCandidate[] {
  const title = targetTitle.trim().toLowerCase();
  if (!title) return [];
  const matched: VodSourceCandidate[] = [];
  for (const source of sources) {
    if (excludeSourceKeys?.has(source.key)) continue;
    const hits = list.filter((r) => r.sourceKey === source.key);
    const exact =
      hits.find((r) => (r.name || '').trim().toLowerCase() === title) ??
      hits.find((r) => (r.name || '').trim().toLowerCase().startsWith(title));
    if (exact) {
      matched.push({ source, vodId: exact.vodId, item: exact });
    }
  }
  return matched;
}

export function probeResultToEntry(result: QualityProbeResult, now = Date.now()): QualityEntry {
  return {
    height: result.height,
    from: 'probe',
    ...(result.error ? { error: result.error } : {}),
    ...(result.playable !== undefined ? { playable: result.playable } : {}),
    ...(result.ms !== undefined ? { ms: result.ms } : {}),
    timestamp: now,
  };
}

export interface PickFastestOptions {
  qualities: Record<string, QualityEntry>;
  sourceHealth: Record<string, SourceHealthEntry>;
  excludeSourceKeys?: Set<string>;
  probeStream: (
    items: QualityProbeItem[],
    onResult: (result: QualityProbeResult) => void,
    signal: AbortSignal
  ) => Promise<void>;
  onEntries?: (entries: Record<string, QualityEntry>) => void;
  timeoutMs?: number;
  settleWindowMs?: number;
  maxCandidates?: number;
  signal?: AbortSignal;
}

export interface PickFastestResult {
  winner?: VodSourceCandidate;
  results: QualityProbeResult[];
}

/**
 * 并发实测候选来源的真实播放流可用性，返回最快可播源：
 * 1. 已有缓存确认 playable=true 且无错时直接复用最快源；
 * 2. 否则按源站速度排序后流式发往 `/api/quality?stream=1`（开启 verifyPlayable）；
 * 3. 首个确认可播后短暂聚合（默认 220ms）同一批并发完成的更优源，随即中止其余慢源。
 */
export async function pickFastestPlayableCandidate(
  candidates: VodSourceCandidate[],
  options: PickFastestOptions
): Promise<PickFastestResult> {
  const eligible = candidates.filter((c) => !options.excludeSourceKeys?.has(c.source.key));
  if (eligible.length === 0) return { results: [] };

  const now = Date.now();
  const ordered = [...eligible].sort((a, b) => {
    const qa = freshEntry(options.qualities[qualityKey(a.source.key, a.vodId)], now);
    const qb = freshEntry(options.qualities[qualityKey(b.source.key, b.vodId)], now);
    const ta = vodRankTier(qa, options.sourceHealth[a.source.key]);
    const tb = vodRankTier(qb, options.sourceHealth[b.source.key]);
    if (ta !== tb) return tb - ta;
    const la = vodLatencyMs(a.source.key, a.vodId, options.qualities, options.sourceHealth);
    const lb = vodLatencyMs(b.source.key, b.vodId, options.qualities, options.sourceHealth);
    return la - lb;
  });

  // 缓存中已有未过期的实测可播且健康的源，零等待直接返回
  const cachedReady = ordered.find((c) => {
    const entry = freshEntry(options.qualities[qualityKey(c.source.key, c.vodId)], now);
    return entry && !isVodEntryFailed(entry) && entry.playable === true;
  });
  if (cachedReady) {
    return { winner: cachedReady, results: [] };
  }

  // 跳过冷却期内已知失败/不可播的源（若全部失败过，仍允许按排序退避复测前几个）
  const unfailed = ordered.filter(
    (c) => !isVodEntryFailed(freshEntry(options.qualities[qualityKey(c.source.key, c.vodId)], now))
  );
  const maxCandidates = options.maxCandidates ?? 12;
  const pool = (unfailed.length > 0 ? unfailed : ordered).slice(0, maxCandidates);
  const byKey = new Map(pool.map((c) => [qualityKey(c.source.key, c.vodId), c]));

  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  options.signal?.addEventListener('abort', forwardAbort, { once: true });

  const timeoutMs = options.timeoutMs ?? 5500;
  const settleWindowMs = options.settleWindowMs ?? 220;
  const totalTimer = setTimeout(() => controller.abort(), timeoutMs);
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const results: QualityProbeResult[] = [];
  const tempQualities: Record<string, QualityEntry> = { ...options.qualities };
  const playableHits: VodSourceCandidate[] = [];

  try {
    await options.probeStream(
      pool.map((c) => ({ source: c.source, id: c.vodId, verifyPlayable: true })),
      (res) => {
        results.push(res);
        const key = qualityKey(res.sourceKey, res.vodId);
        const entry = probeResultToEntry(res);
        tempQualities[key] = entry;
        const matched = byKey.get(key);
        if (matched && !isVodEntryFailed(res) && res.playable === true) {
          playableHits.push(matched);
          if (!settleTimer) {
            settleTimer = setTimeout(() => controller.abort(), settleWindowMs);
          }
        }
      },
      controller.signal
    );
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    if (!isAbort && options.signal?.aborted) throw err;
  } finally {
    clearTimeout(totalTimer);
    if (settleTimer) clearTimeout(settleTimer);
    options.signal?.removeEventListener('abort', forwardAbort);
  }

  if (results.length > 0 && options.onEntries) {
    const batch: Record<string, QualityEntry> = {};
    for (const r of results) {
      batch[qualityKey(r.sourceKey, r.vodId)] = probeResultToEntry(r);
    }
    options.onEntries(batch);
  }

  if (playableHits.length > 0) {
    const sortedWinners = [...playableHits].sort((a, b) => {
      const qa = tempQualities[qualityKey(a.source.key, a.vodId)];
      const qb = tempQualities[qualityKey(b.source.key, b.vodId)];
      const la = vodLatencyMs(a.source.key, a.vodId, tempQualities, options.sourceHealth);
      const lb = vodLatencyMs(b.source.key, b.vodId, tempQualities, options.sourceHealth);
      if (la !== lb) return la - lb;
      return (qb?.height ?? 0) - (qa?.height ?? 0);
    });
    return { winner: sortedWinners[0], results };
  }

  // 若无明确 playable=true（例如未知格式源站或全超时），退而选择所有探测结果中未报错且最高层的候选
  const nonFailed = pool.filter((c) => !isVodEntryFailed(tempQualities[qualityKey(c.source.key, c.vodId)]));
  return { winner: nonFailed[0], results };
}
