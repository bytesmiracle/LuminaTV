import crypto from 'node:crypto';
import http from 'node:http';

/**
 * 判断请求是否来自「运行本服务的这台电脑、且由本站页面发起」。
 *
 * Host 头由客户端任意填写，不能作为依据；Next 的 Route Handler 又拿不到套接字，
 * 它补上的 x-forwarded-for 也会沿用客户端自带的值。因此在 HTTP 服务器分发请求时，
 * 按真实连接地址打上标记，标记的头名在每个进程内随机生成，外部无法预知和伪造。
 */

const HEADER_KEY = Symbol.for('lumina.peerHeader');
const FORWARD_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded', 'via', 'cf-connecting-ip'];

const LOCAL = 'local';

type Shared = { [HEADER_KEY]?: string };

function isLoopbackAddress(address: string | undefined): boolean {
  return Boolean(address) && /^(::ffff:)?127\.|^::1$/.test(address!);
}

/** 在进程内的 HTTP 服务器上安装来源标记（由 instrumentation 在处理请求前调用，重复调用无副作用） */
export function installPeerStamp(): void {
  const shared = globalThis as Shared;
  if (shared[HEADER_KEY]) return;
  const header = `x-lumina-peer-${crypto.randomBytes(16).toString('hex')}`;
  shared[HEADER_KEY] = header;

  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    if (event === 'request') {
      const req = args[0] as http.IncomingMessage;
      // 经反向代理进来的连接也来自回环地址，带转发头的一律不算本机
      const address = req.socket?.remoteAddress;
      const local = isLoopbackAddress(address) && !FORWARD_HEADERS.some((h) => req.headers[h]);
      req.headers[header] = `${local ? LOCAL : 'remote'} ${address ?? ''}`;
    }
    return Reflect.apply(emit, this, [event, ...args]);
  } as typeof emit;
}

function peerStamp(req: Request): string[] | undefined {
  const header = (globalThis as Shared)[HEADER_KEY];
  return header ? req.headers.get(header)?.split(' ') : undefined;
}

/**
 * 登录限流的分组依据：真实连接地址（IPv6 按 /64 归并，同一设备可随意更换后 64 位）。
 * 只有部署者声明 TRUST_PROXY=1 时才采信反向代理写入的客户端地址。
 */
export function rateLimitKey(req: Request): string {
  if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
    const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip');
    if (forwarded) return forwarded;
  }
  const address = peerStamp(req)?.[1]?.replace(/^::ffff:(?=\d+\.)/, '');
  if (!address) return 'direct';
  if (!address.includes(':')) return address;
  const [head, tail] = address.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).join(':');
}

export function isTrustedLocalRequest(req: Request): boolean {
  if (peerStamp(req)?.[0] !== LOCAL) return false;

  // 防 DNS 重绑定：浏览器访问的必须就是本机地址
  const host = (req.headers.get('host') || '').toLowerCase();
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return false;

  // 防跨站：本机浏览器打开的外部网页也能向 127.0.0.1 发请求
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.get('origin');
  return !origin || origin.toLowerCase() === `http://${host}` || origin.toLowerCase() === `https://${host}`;
}
