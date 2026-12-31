import { describe, expect, it, vi } from 'vitest';
import { api } from './client-api';
import type { SearchResponse, SourceSearchOutcome } from './types';
import { mergeRetriedSearch, settleSearch } from './search-retry';

const item = (sourceKey: string, vodId: string) => ({ sourceKey, vodId, name: vodId }) as SearchResponse['list'][number];

describe('只重试失败的源', () => {
  it('合并新结果并去重，更新失败列表', () => {
    const prev: SearchResponse = {
      list: [item('a', '1')],
      failures: [{ sourceKey: 'b', error: 'x' }, { sourceKey: 'c', error: 'x' }, { sourceKey: 'd', error: 'x' }],
    };
    const merged = mergeRetriedSearch(prev, { list: [item('b', '9'), item('a', '1')], failures: [{ sourceKey: 'c', error: 'y' }] }, ['b', 'c']);
    expect(merged.list.map((i) => `${i.sourceKey}${i.vodId}`)).toEqual(['a1', 'b9']);
    expect(merged.failures).toEqual([{ sourceKey: 'd', error: 'x' }, { sourceKey: 'c', error: 'y' }]);
  });
});

describe('提前结束的搜索', () => {
  it('保留已返回的结果，没等到的源记为失败，便于稍后重试', () => {
    const res = settleSearch(
      [
        { sourceKey: 'a', ok: true, list: [item('a', '1')], ms: 1 },
        { sourceKey: 'b', ok: false, list: [], ms: 1, error: 'HTTP 500' },
      ] as SourceSearchOutcome[],
      ['a', 'b', 'c'],
      '已停止等待'
    );
    expect(res.list).toHaveLength(1);
    expect(res.failures).toEqual([
      { sourceKey: 'b', error: 'HTTP 500', timedOut: undefined },
      { sourceKey: 'c', error: '已停止等待' },
    ]);
  });

  it('连接中途断开时不丢掉已收到的结果', async () => {
    const line = JSON.stringify({ type: 'source', sourceKey: 'a', ok: true, list: [item('a', '1')], ms: 1 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(line + '\n')));
    const sources = ['a', 'b'].map((key) => ({ key, name: key, url: `https://${key}.example.com` }));
    const res = await api.search('x', sources, false, { onSource: () => {} });
    vi.unstubAllGlobals();
    expect(res.list).toHaveLength(1);
    expect(res.failures.map((f) => f.sourceKey)).toEqual(['b']);
  });
});
