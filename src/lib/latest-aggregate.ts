import { filterAdultResults, normalizeTitle } from './cms-parser';
import type { SearchResultItem, SourceConfig } from './types';

export interface SourceHealthLike {
  ok: boolean;
  ms?: number;
  timestamp?: number;
}

export type LatestRawItem = SearchResultItem & {
  updatedAt: number;
  updatedText?: string;
};

export interface LatestVideoItem {
  id: string;
  sourceKey: string;
  vodId: string;
  title: string;
  cover: string;
  remarks?: string;
  typeName?: string;
  year?: string;
  area?: string;
  updatedAt: number;
  updatedText?: string;
  sourceName: string;
  sourceCount: number;
}

export interface LatestAggregateResult {
  items: LatestVideoItem[];
  hasMore: boolean;
}

/** 将各采集站批次数据去重合并并按更新时间倒序排列 */
export function aggregateLatestBatches(
  batches: LatestRawItem[][],
  filterAdult: boolean,
  page: number
): LatestAggregateResult {
  const all = batches.flat().filter((item) => item.name);
  const filtered = filterAdultResults(all, filterAdult);

  const byTitle = new Map<string, LatestVideoItem>();
  for (const item of filtered) {
    const key = normalizeTitle(item.name) || item.name;
    const prev = byTitle.get(key);
    if (!prev) {
      byTitle.set(key, {
        id: `${item.sourceKey}_${item.vodId}`,
        sourceKey: item.sourceKey,
        vodId: item.vodId,
        title: item.name,
        cover: item.pic || '',
        remarks: item.remarks,
        typeName: item.typeName,
        year: item.year,
        area: item.area,
        updatedAt: item.updatedAt,
        updatedText: item.updatedText,
        sourceName: item.sourceName,
        sourceCount: 1,
      });
    } else {
      prev.sourceCount += 1;
      if (item.updatedAt > prev.updatedAt) {
        prev.sourceKey = item.sourceKey;
        prev.vodId = item.vodId;
        prev.updatedAt = item.updatedAt;
        prev.updatedText = item.updatedText;
        if (item.remarks) prev.remarks = item.remarks;
        if (item.pic) prev.cover = item.pic;
      } else if (!prev.cover && item.pic) {
        prev.cover = item.pic;
      }
    }
  }

  const items = Array.from(byTitle.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  return { items, hasMore: items.length >= 15 && page < 20 };
}

/**
 * 并发竞速聚合多路源请求，避免单个挂死/慢源拖垮整体首屏响应：
 * - 当至少有 minReady 个源返回非空结果且经过 softDeadlineMs 后立即先行返回；
 * - 若所有源在期限前均已完成则立即返回；
 * - 超时未完的源仍在后台继续跑完，全部落盘后再通过 onAllSettled 回写服务端缓存。
 */
export async function raceFastBatches<T>(
  tasks: Array<() => Promise<T[]>>,
  opts: {
    minReady?: number;
    softDeadlineMs?: number;
    hardDeadlineMs?: number;
    onAllSettled?: (allBatches: T[][]) => void;
  } = {}
): Promise<T[][]> {
  if (tasks.length === 0) return [];

  const minReady = Math.min(tasks.length, Math.max(1, opts.minReady ?? 3));
  const softDeadlineMs = opts.softDeadlineMs ?? 1600;
  const hardDeadlineMs = Math.max(softDeadlineMs, opts.hardDeadlineMs ?? 3800);

  const results: T[][] = new Array(tasks.length).fill(null).map(() => []);
  let settledCount = 0;
  let readyNonEmpty = 0;
  let softElapsed = false;
  let resolved = false;

  return new Promise<T[][]>((resolve) => {
    let softTimer: ReturnType<typeof setTimeout> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupTimers = () => {
      if (softTimer !== null) {
        clearTimeout(softTimer);
        softTimer = null;
      }
      if (hardTimer !== null) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
    };

    const finishEarly = () => {
      if (resolved) return;
      resolved = true;
      cleanupTimers();
      resolve(results.map((r) => [...r]));
    };

    softTimer = setTimeout(() => {
      softElapsed = true;
      if (readyNonEmpty >= minReady) {
        finishEarly();
      }
    }, softDeadlineMs);

    hardTimer = setTimeout(() => {
      finishEarly();
    }, hardDeadlineMs);

    const promises = tasks.map((run, idx) =>
      run()
        .then((items) => {
          results[idx] = Array.isArray(items) ? items : [];
          if (results[idx].length > 0) {
            readyNonEmpty += 1;
          }
        })
        .catch(() => {
          results[idx] = [];
        })
        .finally(() => {
          settledCount += 1;
          if (settledCount >= tasks.length) {
            if (!resolved) {
              finishEarly();
            } else {
              opts.onAllSettled?.(results.map((r) => [...r]));
            }
          } else if (softElapsed && readyNonEmpty >= minReady) {
            finishEarly();
          }
        })
    );

    void promises;
  });
}

export type SportsSubFilter = 'all' | 'basketball' | 'nba' | 'cba' | 'football' | 'youth' | 'other';

export interface CmsCategoryNode {
  type_id?: string | number;
  type_pid?: string | number;
  type_name?: string;
}

const SPORTS_CLASS_RE = /体育赛事|体育|足球|篮球|NBA|CBA|WCBA|综合体育|斯诺克|台球|网球|羽毛球|乒乓球|赛车|UFC|F1|其他赛事/i;
const SPORTS_ROOT_NAME_RE = /^(?:体育|体育赛事|体育频道|体育直播)$/i;
const SPORTS_BASKETBALL_RE = /篮球|NBA|CBA|WCBA/i;
const SPORTS_FOOTBALL_RE = /足球|英超|西甲|欧冠|意甲|德甲|法甲|中超|亚冠|世界杯/i;
const SPORTS_YOUTH_RE = /青少年|少儿|青超|耐高|CHBL|NYBO|\bU1\d\b|\bU2\d\b/i;

/**
 * 从采集站 `ac=list` 分类树中提取可实际拉取到体育视频的叶子分类 ID：
 * 多数 MacCMS 资源站会把「NBA / 篮球 / 足球」挂载在父分类「体育赛事 (pid=0)」下，
 * 只请求父分类 `t=40` 会漏掉绝大部分子分类赛事；
 * 传入 subFilter 时只精准提取对应小类（如仅足球、仅篮球、仅台球/其他赛事），避免某类霸榜导致其他赛事看不到。
 */
export function pickSportsCategoryIds(
  classes: CmsCategoryNode[],
  maxIds = 4,
  subFilter: SportsSubFilter = 'all'
): string[] {
  if (!Array.isArray(classes) || classes.length === 0) return [];

  const parentIdsWithChildren = new Set<string>();
  const rootSportsIds = new Set<string>();

  for (const c of classes) {
    if (c.type_pid !== undefined && c.type_pid !== null && String(c.type_pid) !== '0') {
      parentIdsWithChildren.add(String(c.type_pid));
    }
    const id = c.type_id !== undefined && c.type_id !== null ? String(c.type_id) : '';
    const name = typeof c.type_name === 'string' ? c.type_name.trim() : '';
    if (id && name && SPORTS_ROOT_NAME_RE.test(name)) {
      rootSportsIds.add(id);
    }
  }

  const candidates: Array<{ id: string; priority: number }> = [];
  const seen = new Set<string>();

  for (const c of classes) {
    const id = c.type_id !== undefined && c.type_id !== null ? String(c.type_id) : '';
    const name = typeof c.type_name === 'string' ? c.type_name.trim() : '';
    const pid = c.type_pid !== undefined && c.type_pid !== null ? String(c.type_pid) : '';
    if (!id || seen.has(id)) continue;

    const isChildOfSportsRoot = pid !== '' && pid !== '0' && rootSportsIds.has(pid);
    const isSportsNamed = name !== '' && SPORTS_CLASS_RE.test(name);
    if (!isChildOfSportsRoot && !isSportsNamed) continue;

    // 有下级子分类的父节点跳过，优先扫具体子分类
    if (parentIdsWithChildren.has(id) && rootSportsIds.has(id)) continue;

    const isBasketball = SPORTS_BASKETBALL_RE.test(name);
    const isFootball = SPORTS_FOOTBALL_RE.test(name);
    const isRootName = SPORTS_ROOT_NAME_RE.test(name);

    if (subFilter === 'football' && !isFootball) continue;
    if ((subFilter === 'basketball' || subFilter === 'nba' || subFilter === 'cba') && !isBasketball) continue;
    if (subFilter === 'other' && (isBasketball || isFootball || isRootName)) continue;

    let priority = 2;
    if (isBasketball) priority = subFilter === 'nba' && /NBA/i.test(name) ? -1 : 0;
    else if (isFootball) priority = 1;
    else if (isRootName) priority = 3;

    seen.add(id);
    candidates.push({ id, priority });
  }

  if (candidates.length === 0) {
    // 只有源站完全没有子分类时（例如单一「体育」分类）才回退根分类，保障 football/basketball/youth 等仍能通过关键字或混排查询返回内容
    for (const id of rootSportsIds) {
      candidates.push({ id, priority: 3 });
    }
  }

  return candidates
    .sort((a, b) => a.priority - b.priority)
    .slice(0, maxIds)
    .map((c) => c.id);
}

/** 按目标赛事子分类精确校验条目归属，过滤混入的无关关键词占位（如无尽未命中返回的非体育条目） */
export function matchesSportsSubFilter(
  item: { title?: string; name?: string; typeName?: string },
  subFilter: SportsSubFilter
): boolean {
  if (subFilter === 'all') return true;
  const typeName = item.typeName || '';
  const title = item.title || item.name || '';
  const hay = `${typeName} ${title}`;

  switch (subFilter) {
    case 'football':
      return SPORTS_FOOTBALL_RE.test(hay);
    case 'basketball':
      return SPORTS_BASKETBALL_RE.test(hay);
    case 'nba':
      return /\bNBA\b/i.test(hay);
    case 'cba':
      return /\b(?:CBA|WCBA)\b/i.test(hay);
    case 'youth':
      return (
        SPORTS_YOUTH_RE.test(hay) &&
        /(?:足球|篮球|排球|乒乓球|羽毛球|网球|田径|游泳|联赛|锦标赛|公开赛|挑战赛|巡回赛|邀请赛|精英赛|冠军赛|杯赛|世界杯|亚洲杯|全运会|NYBO|耐高|CHBL|\bU1\d\b|\bU2\d\b)/i.test(
          hay
        )
      );
    case 'other':
      return !SPORTS_FOOTBALL_RE.test(hay) && !SPORTS_BASKETBALL_RE.test(hay);
    default:
      return true;
  }
}

/**
 * 按历史健康状态与测速延迟对点播源排序（健康低延迟优先，未测其次，近期失败垫底），
 * 让最新入库与影视解说优先打到最快的可用源。
 */
export function sortFastVodSources<T extends Pick<SourceConfig, 'key'>>(
  sources: T[],
  sourceHealth: Record<string, SourceHealthLike | undefined>
): T[] {
  return [...sources].sort((a, b) => {
    const ha = sourceHealth[a.key];
    const hb = sourceHealth[b.key];
    const scoreA = ha?.ok ? (ha.ms && ha.ms > 0 ? ha.ms : 1000) : ha ? 90_000 : 10_000;
    const scoreB = hb?.ok ? (hb.ms && hb.ms > 0 ? hb.ms : 1000) : hb ? 90_000 : 10_000;
    return scoreA - scoreB;
  });
}
