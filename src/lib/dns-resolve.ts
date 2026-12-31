import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * 出网域名解析（SSRF 预检与连接层共用）。
 *
 * 不直接用 dns.lookup：它走 getaddrinfo 并占用 libuv 线程池，且慢 I/O 最多只能用一半线程。
 * 本机某个 DNS 服务器无响应时单次可达 11s+、同时只能跑 2 个，几十个片源会整批超时。
 * resolve4/resolve6 走 c-ares，不占线程池、可大规模并行。
 *
 * 顺序：hosts 文件 → resolve4/resolve6 → 限时的 lookup 兜底（mDNS / VPN 分流等场景）。
 */

const QUERY_TIMEOUT_MS = 2000;
const LOOKUP_TIMEOUT_MS = 3000;
/** 已拿到 IPv4 后最多再等 IPv6 多久 */
const V6_GRACE_MS = 200;
const OK_TTL_MS = 30_000;
const FAIL_TTL_MS = 5_000;
const HOSTS_TTL_MS = 30_000;
const MAX_ENTRIES = 2000;

const HOSTS_PATH =
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
    : '/etc/hosts';

type Entry = { promise: Promise<LookupAddress[]>; expiresAt: number };
const cache = new Map<string, Entry>();
let hostsCache: { map: Promise<Map<string, LookupAddress[]>>; expiresAt: number } | null = null;

export function clearDnsCache(): void {
  cache.clear();
  hostsCache = null;
}

export function parseHosts(text: string): Map<string, LookupAddress[]> {
  const map = new Map<string, LookupAddress[]>();
  for (const line of text.split(/\r?\n/)) {
    const [address, ...names] = line.split('#', 1)[0].trim().split(/\s+/);
    const family = /^\d{1,3}(\.\d{1,3}){3}$/.test(address) ? 4 : /^[0-9a-f:.]*:[0-9a-f:.]*$/i.test(address) ? 6 : 0;
    if (!family) continue;
    for (const name of names) {
      const key = name.toLowerCase();
      map.set(key, [...(map.get(key) ?? []), { address, family }]);
    }
  }
  return map;
}

function readHosts(): Promise<Map<string, LookupAddress[]>> {
  if (!hostsCache || Date.now() > hostsCache.expiresAt) {
    hostsCache = {
      map: readFile(HOSTS_PATH, 'utf8').then(parseHosts, () => new Map()),
      expiresAt: Date.now() + HOSTS_TTL_MS,
    };
  }
  return hostsCache.map;
}

/** 到点即以空结果返回；底层查询失败同样视为空 */
function within(query: Promise<LookupAddress[]>, ms: number): Promise<LookupAddress[]> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), ms);
    const done = (list: LookupAddress[]) => {
      clearTimeout(timer);
      resolve(list);
    };
    query.then(done, () => done([]));
  });
}

/** 与 getaddrinfo 的默认行为一致：本机没有公网 IPv6 时，不返回必然连不上的 IPv6 地址 */
function hasGlobalIPv6(): boolean {
  return Object.values(os.networkInterfaces()).some((list) =>
    list?.some((i) => i.family === 'IPv6' && !i.internal && /^[23]/.test(i.address))
  );
}

async function resolveUncached(host: string): Promise<LookupAddress[]> {
  const pinned = (await readHosts()).get(host);
  if (pinned) return pinned;

  const tag = (family: 4 | 6) => (list: string[]) => list.map((address) => ({ address, family }));
  const allowV6 = hasGlobalIPv6();
  const v6 = allowV6 ? within(dns.resolve6(host).then(tag(6)), QUERY_TIMEOUT_MS) : Promise.resolve([]);
  const v4 = await within(dns.resolve4(host).then(tag(4)), QUERY_TIMEOUT_MS);
  if (v4.length && !allowV6) return v4;
  const found = [...v4, ...(await (v4.length ? within(v6, V6_GRACE_MS) : v6))];
  if (found.length) return found;

  const fallback = await within(dns.lookup(host, { all: true }), LOOKUP_TIMEOUT_MS);
  if (fallback.length) return fallback;
  throw Object.assign(new Error(`域名解析失败: ${host}`), { code: 'ENOTFOUND' });
}

/** 解析域名的全部地址；同名并发合并、短时缓存，失败时抛错（总耗时有上限） */
export function resolveHostAddresses(hostname: string): Promise<LookupAddress[]> {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  const hit = cache.get(host);
  if (hit && Date.now() < hit.expiresAt) return hit.promise;

  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  // 查询期间不过期，完成后再按成败设置有效期
  const entry: Entry = { promise: resolveUncached(host), expiresAt: Infinity };
  cache.delete(host);
  cache.set(host, entry);
  entry.promise.then(
    () => { entry.expiresAt = Date.now() + OK_TTL_MS; },
    () => { entry.expiresAt = Date.now() + FAIL_TTL_MS; }
  );
  return entry.promise;
}
