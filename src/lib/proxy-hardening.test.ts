import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./dns-resolve', () => ({
  resolveHostAddresses: vi.fn(async (host: string) => [
    { address: host.endsWith('.loop.test') ? '127.0.0.1' : host.endsWith('.meta.test') ? '169.254.169.254' : '93.184.216.34', family: 4 },
  ]),
}));

import { handleLiveStreamRequest, handleProxyRequest } from './proxy-handlers';
import { checkLiveUrlAllowed } from './ssrf';

const ENV = ['AUTH_MODE', 'LIVE_ALLOW_PRIVATE', 'LIVE_ALLOW_LOOPBACK', 'NO_PROXY'] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.AUTH_MODE = 'settings';
  process.env.NO_PROXY = '*';
  delete process.env.LIVE_ALLOW_PRIVATE;
  delete process.env.LIVE_ALLOW_LOOPBACK;
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const upstream = (body: BodyInit, type: string | null, status = 200) =>
  vi.stubGlobal('fetch', vi.fn(async () => {
    const res = new Response(body, { status });
    if (type) res.headers.set('content-type', type);
    else res.headers.delete('content-type');
    return res;
  }));
const req = () => new Request('http://127.0.0.1:2026/api/proxy');

function expectInert(res: Response) {
  expect(res.headers.get('content-security-policy')).toContain('sandbox');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('content-type') || '').not.toMatch(/html|xml|javascript/);
}

describe('代理响应不能在本站域名下执行', () => {
  it.each(['text/html; charset=utf-8', 'application/xhtml+xml', 'text/xml', 'text/javascript'])(
    '点播代理：%s',
    async (type) => {
      upstream('<script>1</script>', type);
      expectInert(await handleProxyRequest(req(), 'https://up.example.com/page'));
    }
  );

  it('点播代理：上游没有声明类型时也禁止嗅探', async () => {
    upstream('<script>1</script>', null);
    expectInert(await handleProxyRequest(req(), 'https://up.example.com/page'));
  });

  it('图片类型保持不变，SVG 由 sandbox 约束', async () => {
    upstream('<svg/>', 'image/svg+xml');
    const res = await handleProxyRequest(req(), 'https://up.example.com/a.svg');
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('伪装成 HTML 的视频分片仍能取到内容', async () => {
    upstream('segment-bytes', 'text/html');
    const res = await handleProxyRequest(req(), 'https://up.example.com/seg.html');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('segment-bytes');
  });

  it('m3u8 与直播流同样带安全头', async () => {
    upstream('#EXTM3U\n', 'application/vnd.apple.mpegurl');
    expectInert(await handleProxyRequest(req(), 'https://up.example.com/a.m3u8'));
    expectInert(await handleLiveStreamRequest(req(), 'https://up.example.com/a.m3u8'));
    upstream('FLV-bytes', 'video/x-flv');
    expectInert(await handleLiveStreamRequest(req(), 'https://up.example.com/a.flv'));
  });
});

describe('直播代理不能用来读取内部页面', () => {
  it.each(['text/html', 'application/json', 'text/plain'])('拒绝 %s 内容', async (type) => {
    upstream('{"secret":1}', type);
    const res = await handleLiveStreamRequest(req(), 'https://up.example.com/admin');
    expect(res.status).toBe(415);
    expect(await res.text()).not.toContain('secret');
  });

  it('类型标错但内容确实是 FLV / TS 时放行', async () => {
    upstream('FLV\x01rest', 'text/html');
    const flv = await handleLiveStreamRequest(req(), 'https://up.example.com/live');
    expect(flv.status).toBe(200);
    expect(await flv.text()).toBe('FLV\x01rest');
    upstream(new Uint8Array([0x47, 1, 2, 3]), 'text/plain');
    expect((await handleLiveStreamRequest(req(), 'https://up.example.com/live')).status).toBe(200);
  });

  it('HLS 密钥（16 字节）与字幕不受影响', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response('0123456789abcdef', { headers: { 'content-type': 'text/plain', 'content-length': '16' } })));
    expect((await handleLiveStreamRequest(req(), 'https://up.example.com/key')).status).toBe(200);
    upstream('WEBVTT\n', 'text/vtt');
    expect((await handleLiveStreamRequest(req(), 'https://up.example.com/a.vtt')).status).toBe(200);
  });

  it('.m3u8 地址返回的不是播放列表时不回传正文', async () => {
    upstream('<html>secret</html>', 'text/html');
    const res = await handleLiveStreamRequest(req(), 'https://up.example.com/x.m3u8');
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('secret');
  });
});

describe('LIVE_ALLOW_PRIVATE=1 的放行范围', () => {
  beforeEach(() => {
    process.env.LIVE_ALLOW_PRIVATE = '1';
  });

  it.each(['http://192.168.1.10:8080/a.m3u8', 'http://10.0.0.2/a', 'http://[fd00::1]/a', 'https://up.example.com/a'])(
    '放行 %s',
    async (url) => expect((await checkLiveUrlAllowed(url)).ok).toBe(true)
  );

  it.each([
    'http://127.0.0.1:2098/admin',
    'http://localhost:2098/admin',
    'http://[::1]/a',
    'http://[::ffff:127.0.0.1]/a',
    'http://0.0.0.0/a',
    'http://169.254.169.254/latest/meta-data',
    'http://x.loop.test/a',
    'http://x.meta.test/a',
  ])('拒绝 %s', async (url) => expect((await checkLiveUrlAllowed(url)).ok).toBe(false));

  it('未声明类型的内网响应须是流媒体才转发', async () => {
    upstream('internal config', null);
    expect((await handleLiveStreamRequest(req(), 'http://192.168.1.10/config')).status).toBe(415);
  });

  it('LIVE_ALLOW_LOOPBACK=1 只额外放开本机地址', async () => {
    process.env.LIVE_ALLOW_LOOPBACK = '1';
    expect((await checkLiveUrlAllowed('http://127.0.0.1:35455/a.m3u8')).ok).toBe(true);
    expect((await checkLiveUrlAllowed('http://169.254.169.254/')).ok).toBe(false);
  });

  it('经跳转到达本机地址同样被拦', async () => {
    const server = http.createServer((_q, s) => s.end('INTERNAL'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${port}/` } })));
    try {
      const res = await handleLiveStreamRequest(req(), 'http://192.168.1.10/live');
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain('INTERNAL');
    } finally {
      server.close();
    }
  });
});

describe('代理读取边界', () => {
  const DOUBAN = 'https://img1.doubanio.com/view/photo/x.jpg';

  it('未登录的图片通道只返回图片', async () => {
    process.env.AUTH_MODE = 'full';
    upstream('<html>', 'text/html');
    expect((await handleProxyRequest(req(), DOUBAN)).status).toBe(403);
    upstream('<svg/>', 'image/svg+xml');
    expect((await handleProxyRequest(req(), DOUBAN)).status).toBe(403);
    upstream('img', 'image/webp');
    expect((await handleProxyRequest(req(), DOUBAN)).status).toBe(200);
  });

  it('播放列表过大时中止，不整体读入内存', async () => {
    const big = '#EXTM3U\n' + 'x'.repeat(9 * 1024 * 1024);
    upstream(big, 'application/vnd.apple.mpegurl');
    expect((await handleProxyRequest(req(), 'https://up.example.com/a.m3u8')).status).toBe(502);
    upstream(big, 'application/vnd.apple.mpegurl');
    expect((await handleLiveStreamRequest(req(), 'https://up.example.com/a.m3u8')).status).toBe(502);
  });

  it('跳转后才是播放列表时同样改写分片地址', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('/play')
        ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/v/a.m3u8?t=1' } })
        : new Response('#EXTM3U\n#EXTINF:1,\nseg.ts\n', { headers: { 'content-type': 'text/plain' } })
    ));
    const res = await handleProxyRequest(req(), 'https://up.example.com/play');
    expect(await res.text()).toContain(encodeURIComponent('https://cdn.example.com/v/seg.ts'));
  });
});
