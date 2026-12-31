import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn(), lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ default: mocks }));

import { clearDnsCache, parseHosts, resolveHostAddresses } from './dns-resolve';
import { checkUpstreamAllowed } from './ssrf';

const withInterface = (address: string) =>
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    eth: [{ address, family: address.includes(':') ? 'IPv6' : 'IPv4', internal: false } as os.NetworkInterfaceInfo],
  });
afterEach(() => vi.restoreAllMocks());

const never = () => new Promise<never>(() => {});

beforeEach(() => {
  clearDnsCache();
  mocks.resolve4.mockReset().mockResolvedValue(['93.184.216.34']);
  mocks.resolve6.mockReset().mockResolvedValue([]);
  mocks.lookup.mockReset().mockImplementation(never);
});

describe('resolveHostAddresses', () => {
  it('getaddrinfo 卡死时，几十个域名仍能并行快速通过出网校验', async () => {
    const start = Date.now();
    const verdicts = await Promise.all(
      Array.from({ length: 40 }, (_, i) => checkUpstreamAllowed(`https://src-${i}.example.com/api`))
    );
    expect(verdicts.every((v) => v.ok)).toBe(true);
    expect(Date.now() - start).toBeLessThan(3000);
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it('IPv6 查询卡死时不拖住已经拿到的 IPv4 结果', async () => {
    mocks.resolve6.mockImplementation(never);
    const start = Date.now();
    await expect(resolveHostAddresses('v4.example.com')).resolves.toEqual([
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('本机没有公网 IPv6 时不返回连不上的 IPv6 地址', async () => {
    mocks.resolve6.mockResolvedValue(['2606:4700::1']);
    withInterface('192.168.1.2');
    await expect(resolveHostAddresses('dual.example.com')).resolves.toHaveLength(1);
    clearDnsCache();
    withInterface('2001:db8::2');
    await expect(resolveHostAddresses('dual.example.com')).resolves.toHaveLength(2);
  });

  it('同一域名的并发与后续查询只解析一次', async () => {
    await Promise.all([resolveHostAddresses('a.example.com'), resolveHostAddresses('A.example.com')]);
    await resolveHostAddresses('a.example.com');
    expect(mocks.resolve4).toHaveBeenCalledTimes(1);
  });

  it('DNS 服务器查不到时回退 getaddrinfo', async () => {
    mocks.resolve4.mockRejectedValue(new Error('ENOTFOUND'));
    mocks.lookup.mockResolvedValue([{ address: '203.0.113.9', family: 4 }]);
    await expect(resolveHostAddresses('nas.example.com')).resolves.toEqual([
      { address: '203.0.113.9', family: 4 },
    ]);
  });

  it('全部卡死时按上限失败，不会无限等待', async () => {
    await resolveHostAddresses('warm.example.com'); // hosts 文件是真实 I/O，先读入缓存
    vi.useFakeTimers();
    try {
      mocks.resolve4.mockImplementation(never);
      mocks.resolve6.mockImplementation(never);
      const result = expect(resolveHostAddresses('dead.example.com')).rejects.toThrow(/解析/);
      await vi.advanceTimersByTimeAsync(6000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it('解析到内网的域名仍被拦截', async () => {
    mocks.resolve4.mockResolvedValue(['93.184.216.34', '192.168.1.5']);
    expect((await checkUpstreamAllowed('https://evil.example.com/')).ok).toBe(false);
  });
});

describe('parseHosts', () => {
  it('读取 hosts 映射并忽略注释与非法行', () => {
    const map = parseHosts('# c\n1.2.3.4 Foo.test bar.test # x\n::1 foo.test\nbad line\n');
    expect(map.get('foo.test')).toEqual([
      { address: '1.2.3.4', family: 4 },
      { address: '::1', family: 6 },
    ]);
    expect(map.get('bar.test')).toHaveLength(1);
    expect(map.has('line')).toBe(false);
  });
});
