import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/auth/route';
import { installPeerStamp, rateLimitKey } from './local-request';

let server: http.Server;
let port: number;
const stamped: string[] = [];

beforeAll(async () => {
  process.env.PASSWORD = 'test-password-123';
  delete process.env.TRUST_PROXY;
  installPeerStamp();
  server = http.createServer(async (msg, out) => {
    const chunks: Buffer[] = [];
    for await (const c of msg) chunks.push(c as Buffer);
    msg.headers['x-forwarded-for'] ??= msg.socket.remoteAddress;
    const req = new Request('http://internal.test/', {
      method: 'POST',
      headers: msg.headers as Record<string, string>,
      body: Buffer.concat(chunks),
    });
    stamped.push(rateLimitKey(req));
    out.writeHead((await POST(req)).status).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

function login(from: string, password: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'POST', localAddress: from, agent: false, headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify({ password }));
  });
}

describe('登录限流按真实连接地址区分', () => {
  it('一台设备输错多次只锁它自己，伪造转发头也绕不过', async () => {
    for (let i = 0; i < 10; i++) expect(await login('127.0.0.2', 'wrong')).toBe(401);
    expect(await login('127.0.0.2', 'wrong', { 'x-forwarded-for': '9.9.9.9' })).toBe(429);
    expect(await login('127.0.0.3', 'test-password-123')).toBe(200);
    expect(new Set(stamped).size).toBe(2);
  });
});
