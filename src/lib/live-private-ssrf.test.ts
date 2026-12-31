import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkLiveUrlAllowed } from './ssrf';
import { fetchUpstream } from './fetch-utils';

/**
 * #980 回归：直播四个入口（epg / playlist / probe / stream 代理）都无条件传
 * `allowPrivate: true`，而这个标志此前被原样交给受保护作用域，于是 #941 那层
 * 连接时 DNS 校验在直播路径上整层失效——预检放行、连接时不再复查。
 *
 * 复现形状就是 DNS Rebinding：预检与连接时得到不同答案。
 * - 预检（isBlockedByDNS）→ 这里让它解析失败，按现有语义「解析失败不阻断」，预检返回 ok；
 * - 连接时（safeLookup）→ 这里让它答 127.0.0.1。
 * 解析器整体 mock 掉，用例不依赖外网与真实 DNS，docker 构建里跑 npm test 也稳定。
 */
const REBIND_HOST = 'rebind.invalid';
const SECRET = 'INTERNAL-SECRET-FROM-127.0.0.1';

const answers = vi.hoisted(() => ({ calls: 0 }));

vi.mock('./dns-resolve', () => ({
  resolveHostAddresses: async () => {
    // 首次为预检（解析失败），之后为连接层（答回环地址）
    if (answers.calls++ === 0) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return [{ address: '127.0.0.1', family: 4 }];
  },
}));

/** 取拒绝原因：.catch 会和成功值 Response 联成联合类型，断言 message 时反而报错 */
async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error('预期抛错但没有');
    },
    (err: unknown) => err as Error
  );
}

describe('直播口径的连接层 SSRF 校验 (#980)', () => {
  let server: http.Server;
  let url: string;
  let savedNoProxy: string | undefined;

  beforeEach(async () => {
    answers.calls = 0;
    delete process.env.LIVE_ALLOW_PRIVATE;
    delete process.env.LIVE_ALLOW_LOOPBACK;
    // 本组用例专门验证连接层 Agent 的 DNS Rebinding 防线。#992 起只要环境里
    // 配了 HTTP(S)_PROXY，fetch 就会改用 ProxyAgent，连接层校验整层失效——
    // 用 NO_PROXY=* 强制直连，避免测试意图被宿主机的代理设置悄悄改写。
    savedNoProxy = process.env.NO_PROXY;
    process.env.NO_PROXY = '*';
    server = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end(SECRET);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    url = `http://${REBIND_HOST}:${addr.port}/live.m3u8`;
  });

  afterEach(async () => {
    delete process.env.LIVE_ALLOW_PRIVATE;
    delete process.env.LIVE_ALLOW_LOOPBACK;
    if (savedNoProxy === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = savedNoProxy;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('预检本身放行该地址，所以拦截只能发生在连接层', async () => {
    await expect(checkLiveUrlAllowed(url)).resolves.toEqual({ ok: true });
  });

  it('未设 LIVE_ALLOW_PRIVATE 时，直播口径的请求必须在连接层被拦', async () => {
    const err = await rejection(
      fetchUpstream(url, { timeoutMs: 5000, retries: 0, allowPrivate: true })
    );
    expect(err.message).toBe('连接目标被拒绝: 目标地址解析到私有/保留网络 (127.0.0.1)');
  });

  it('safeRedirects:false 的另一条调用路径同样被拦', async () => {
    await expect(
      fetchUpstream(url, { timeoutMs: 5000, retries: 0, allowPrivate: true, safeRedirects: false })
    ).rejects.toThrow(/连接目标被拒绝: 目标地址解析到私有\/保留网络/);
  });

  it('LIVE_ALLOW_PRIVATE=1 时自建内网 IPTV 仍放行（不能把功能一起修没）', async () => {
    process.env.LIVE_ALLOW_PRIVATE = '1';
    process.env.LIVE_ALLOW_LOOPBACK = '1'; // 测试服务只能监听本机
    const res = await fetchUpstream(url, { timeoutMs: 5000, retries: 0, allowPrivate: true });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SECRET);
  });

  it('只设 LIVE_ALLOW_PRIVATE=1 时，连接层仍拦截解析到本机的域名', async () => {
    process.env.LIVE_ALLOW_PRIVATE = '1';
    await expect(
      fetchUpstream(url, { timeoutMs: 5000, retries: 0, allowPrivate: true })
    ).rejects.toThrow(/连接目标被拒绝/);
  });

  it('开关只作用于直播口径：点播路径即使开了开关也仍然严格', async () => {
    process.env.LIVE_ALLOW_PRIVATE = '1';
    await expect(fetchUpstream(url, { timeoutMs: 5000, retries: 0 })).rejects.toThrow(
      /连接目标被拒绝: 目标地址解析到私有\/保留网络/
    );
  });
});