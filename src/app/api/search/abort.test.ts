import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dnsMock = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn(), lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ default: dnsMock }));

import { POST } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';

const cms = () =>
  new Response(JSON.stringify({ code: 1, pagecount: 1, list: [{ vod_id: 1, vod_name: '断开测试' }] }), {
    headers: { 'content-type': 'application/json' },
  });

function request(host: string, signal?: AbortSignal, stream = true) {
  return new Request(`https://local.test/api/search${stream ? '?stream=1' : ''}`, {
    method: 'POST',
    headers: { cookie: `${SESSION_COOKIE}=${signSession().token}` },
    body: JSON.stringify({ wd: '断开测试', sources: [{ key: 'a', name: 'A', url: `https://${host}/api` }] }),
    signal,
  });
}

/** 挂起直到收到中断信号的上游 */
function hangingUpstream() {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      signals.push(init.signal!);
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      });
    })
  );
  return signals;
}

beforeAll(() => {
  process.env.PASSWORD = 'test-password-123';
});
beforeEach(() => {
  dnsMock.resolve4.mockResolvedValue(['93.184.216.34']);
  dnsMock.resolve6.mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('搜索中断', () => {
  it('客户端断开后中止上游请求，且不缓存半截结果', async () => {
    const signals = hangingUpstream();
    const client = new AbortController();
    const res = await POST(request('abort-req.example.com', client.signal));
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    client.abort();
    await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
    await res.text().catch(() => '');

    vi.stubGlobal('fetch', vi.fn(async () => cms()));
    const retry = await POST(request('abort-req.example.com', undefined, false));
    expect((await retry.json()).list).toHaveLength(1);
  });

  it('响应流被取消时同样中止上游请求', async () => {
    const signals = hangingUpstream();
    const res = await POST(request('abort-cancel.example.com'));
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    await res.body!.cancel();
    await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
  });

  it('DNS 校验耗时计入单源超时', async () => {
    vi.useFakeTimers();
    vi.doMock('@/lib/ssrf', async (orig) => ({
      ...(await orig<typeof import('@/lib/ssrf')>()),
      checkUpstreamAllowed: () => new Promise(() => {}),
    }));
    vi.resetModules();
    const { POST: post } = await import('./route');
    let body: { failures: Array<{ timedOut?: boolean }> } | undefined;
    void post(request('slow-dns.example.com', undefined, false)).then(async (r) => {
      body = await r.json();
    });
    await vi.advanceTimersByTimeAsync(10_500);
    expect(body?.failures[0].timedOut).toBe(true);
    vi.doUnmock('@/lib/ssrf');
  });
});

describe('失败结果', () => {
  it('不缓存，立即重试会重新请求片源', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })));
    for (const stream of [false, true]) {
      const res = await POST(request('retry-fail.example.com', undefined, stream));
      expect(await res.text()).toContain('503');
    }
    vi.stubGlobal('fetch', vi.fn(async () => cms()));
    const retry = await POST(request('retry-fail.example.com', undefined, false));
    expect(await retry.json()).toMatchObject({ failures: [], list: [{ name: '断开测试' }] });
  });
});
