import type { SearchResponse, SourceSearchOutcome } from './types';

/** 把「只重试失败源」的结果并回原搜索结果 */
export function mergeRetriedSearch(
  prev: SearchResponse,
  retried: SearchResponse,
  retriedKeys: string[]
): SearchResponse {
  const id = (i: SearchResponse['list'][number]) => `${i.sourceKey}\n${i.vodId}`;
  const seen = new Set(prev.list.map(id));
  return {
    list: [...prev.list, ...retried.list.filter((i) => !seen.has(id(i)))],
    failures: [...prev.failures.filter((f) => !retriedKeys.includes(f.sourceKey)), ...retried.failures],
  };
}

/** 搜索提前结束（用户停止等待、连接中断）：用已收到的逐源结果收尾，没等到的源记为失败 */
export function settleSearch(outcomes: SourceSearchOutcome[], sourceKeys: string[], reason: string): SearchResponse {
  const settled = new Set(outcomes.map((o) => o.sourceKey));
  return {
    list: outcomes.flatMap((o) => o.list),
    failures: [
      ...outcomes
        .filter((o) => !o.ok)
        .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut })),
      ...sourceKeys.filter((key) => !settled.has(key)).map((key) => ({ sourceKey: key, error: reason })),
    ],
  };
}
