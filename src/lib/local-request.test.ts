import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ytdlp', () => ({
  installOrUpdateYtDlp: vi.fn(async () => ({ installed: true })),
  extractWithYtDlp: vi.fn(async () => ({})),
  getYtDlpStatus: vi.fn(async () => ({})),
}));
vi.mock('@/lib/ffmpeg-live', () => ({ installFfmpegBinary: vi.fn(async () => ({ installed: true })) }));
vi.mock('@/lib/auto-updater', () => ({
  detectInstallTarget: () => ({ canSelfUpdate: true }),
  applyUpdateAndRestart: vi.fn(async () => ({ ok: true })),
}));

import { installPeerStamp } from './local-request';
import { POST as ytdlp } from '@/app/api/ytdlp/route';
import { POST as updater } from '@/app/api/updater/route';
import { POST as transcode } from '@/app/api/live/transcode/route';

const ROUTES = {
  ytdlp: [ytdlp, { action: 'install' }],
  updater: [updater, { action: 'apply' }],
  transcode: [transcode, {}],
} as const;

let server: http.Server;
let port: number;

/** 经真实 HTTP 服务调用路由，与 Next 一样把原始请求头转成 Request */
beforeAll(async () => {
  process.env.PASSWORD = 'test-password-123';
  process.env.AUTH_MODE = 'settings';
  installPeerStamp();
  server = http.createServer(async (msg, out) => {
    const [route, body] = ROUTES[msg.url!.slice(1) as keyof typeof ROUTES];
    // Next 会补上该头，不能据此把本机请求误判为经过反代
    msg.headers['x-forwarded-for'] ??= msg.socket.remoteAddress;
    const res = await route(
      new Request('http://internal.test/', {
        method: 'POST',
        headers: msg.headers as Record<string, string>,
        body: JSON.stringify(body),
      })
    );
    out.writeHead(res.status).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  delete process.env.AUTH_MODE;
  server.close();
});

function call(route: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    http
      .request({ host: '127.0.0.1', port, path: `/${route}`, method: 'POST', agent: false, headers }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      })
      .on('error', reject)
      .end();
  });
}

describe.each(Object.keys(ROUTES))('%s 的本机专属操作', (route) => {
  it('放行本机应用窗口的同源请求', async () => {
    const origin = `http://127.0.0.1:${port}`;
    expect(await call(route, { origin, 'sec-fetch-site': 'same-origin' })).toBe(200);
  });

  it.each([
    ['外站网页发起', { origin: 'https://evil.example' }],
    ['本机其他端口的网页发起', { origin: 'http://127.0.0.1:1' }],
    ['跨站标记', { 'sec-fetch-site': 'cross-site' }],
    ['Origin 为 null', { origin: 'null' }],
    ['DNS 重绑定的域名', { host: 'rebind.example' }],
    ['以 localhost 开头的域名', { host: 'localhost.evil.example' }],
    ['经反向代理转发', { 'x-forwarded-for': '192.168.1.9' }],
    ['伪造来源标记', { 'x-forwarded-for': '127.0.0.1' }],
  ])('拒绝：%s', async (_name, headers) => {
    expect([401, 403]).toContain(await call(route, headers as unknown as Record<string, string>));
  });

  it('拒绝非本机连接伪造的 Host: localhost', async () => {
    const [handler, body] = ROUTES[route as keyof typeof ROUTES];
    const res = await handler(
      new Request('http://internal.test/', {
        method: 'POST',
        headers: { host: 'localhost:2026' },
        body: JSON.stringify(body),
      })
    );
    expect([401, 403]).toContain(res.status);
  });
});

it('来自其他设备的连接即使伪造 Host 也不算本机', async () => {
  const { isTrustedLocalRequest } = await import('./local-request');
  const seen = await new Promise<boolean>((resolve) => {
    const s = http.createServer((msg) => resolve(isTrustedLocalRequest(new Request('http://x.test', { headers: msg.headers as Record<string, string> }))));
    s.emit('request', { headers: { host: 'localhost' }, socket: { remoteAddress: '192.168.1.9' } }, {});
  });
  expect(seen).toBe(false);
});
