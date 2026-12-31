import type { SearchResultItem } from './types';

export type SearchStatusFilter = 'all' | 'completed' | 'ongoing';

const ONGOING_RE = /更新|连载|更至|未完/i;
const COMPLETED_RE =
  /已完结|完结|全\s*\d+\s*[集话期部]|正片|超清|高清|蓝光|原画|4k|2160|1080|720|(?:^|[^a-z])(hd|bd|tc|ts)(?:$|[^a-z])/i;

/** 从 vod_remarks 推断完结/连载状态 */
export function parseRemarksStatus(remarks?: string): 'completed' | 'ongoing' | 'unknown' {
  const r = (remarks || '').trim();
  if (!r) return 'unknown';
  if (ONGOING_RE.test(r)) return 'ongoing';
  if (COMPLETED_RE.test(r)) return 'completed';
  return 'unknown';
}

/** 从 vod_remarks 提取集数/期数，用于「集数最多」排序 */
export function parseEpisodeCount(remarks?: string): number {
  const r = (remarks || '').trim();
  if (!r) return 0;
  // 优先匹配明确带集/话/期/部的数字，或「更新至/更至/全 + 数字」
  const explicit =
    r.match(/(?:全|更新至|更新到|更至|连载至|第)\s*(\d{1,4})\s*[集话期部]?/i) ||
    r.match(/(\d{1,4})\s*[集话期部]/i);
  if (explicit) {
    const n = parseInt(explicit[1], 10);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function groupMatchesStatus(items: SearchResultItem[], filter: SearchStatusFilter): boolean {
  if (filter === 'all') return true;
  return items.some((item) => parseRemarksStatus(item.remarks) === filter);
}

export function groupMaxEpisodes(items: SearchResultItem[]): number {
  let max = 0;
  for (const item of items) {
    const count = parseEpisodeCount(item.remarks);
    if (count > max) max = count;
  }
  return max;
}
