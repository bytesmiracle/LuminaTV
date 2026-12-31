import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-verify-'));
const saved = { data: process.env.LUMINA_DATA_DIR, path: process.env.PATH };
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

beforeAll(() => {
  process.env.LUMINA_DATA_DIR = dir;
  process.env.PATH = ''; // 不使用系统里已装的 ffmpeg / yt-dlp
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  if (saved.data === undefined) delete process.env.LUMINA_DATA_DIR;
  else process.env.LUMINA_DATA_DIR = saved.data;
  process.env.PATH = saved.path;
  fs.rmSync(dir, { recursive: true, force: true });
});

import { installFfmpegBinary } from './ffmpeg-live';
import { getUpdaterStatus, startBackgroundDownload } from './auto-updater';
import { fetchReleaseAsset, parseSha256Digest, parseSha256Sums } from './release-verify';

const ORIGIN = 'https://github.com/o/r/releases/download/v0/';

describe('发布摘要解析', () => {
  const hex = 'a'.repeat(64);
  it('只接受完整的 sha256 摘要', () => {
    expect(parseSha256Digest(`sha256:${hex.toUpperCase()}`)).toBe(hex);
    for (const bad of [null, undefined, '', hex, `md5:${hex}`, 'sha256:abc']) {
      expect(parseSha256Digest(bad)).toBeNull();
    }
  });
  it('从 SHA2-256SUMS 精确匹配文件名', () => {
    const text = `${'b'.repeat(64)}  yt-dlp.exe.sig\n${hex}  yt-dlp.exe\n`;
    expect(parseSha256Sums(text, 'yt-dlp.exe')).toBe(hex);
    expect(parseSha256Sums(text, 'yt-dlp')).toBeNull();
  });
  it('摘要只从 GitHub 官方域名获取，绝不经过镜像', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u);
      if (u.includes('api.github.com')) return new Response('', { status: 403 });
      return new Response(`${hex}  tool\n`);
    }));
    expect(await fetchReleaseAsset('o/r', 'tool', 'SHA2-256SUMS')).toMatchObject({ sha256: hex });
    expect(urls.every((u) => /^https:\/\/(api\.)?github\.com\//.test(u))).toBe(true);
  });
});

describe('更新包下载', () => {
  const good = Buffer.alloc(1024 * 1024 + 10, 1);
  const bad = Buffer.alloc(good.length, 2);
  const serve = (mirrorBody: Buffer) => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u);
      if (u.startsWith('https://github.com/')) throw new Error('fetch failed');
      return new Response(new Uint8Array(mirrorBody));
    }));
    return urls;
  };
  const run = (version: string, digest: string | null) =>
    startBackgroundDownload(version, 'pkg.exe', `${ORIGIN}pkg.exe`, good.length, digest);
  const cached = (v: string) => path.join(os.tmpdir(), 'luminatv-updates', v, 'pkg.exe');
  const versions = ['0.0.1-vtest', '0.0.2-vtest', '0.0.3-vtest', '0.0.4-vtest'];
  afterAll(() => versions.forEach((v) => fs.rmSync(path.dirname(cached(v)), { recursive: true, force: true })));

  it('拒绝镜像返回的同尺寸篡改包', async () => {
    serve(bad);
    await run(versions[0], sha(good));
    expect(getUpdaterStatus().state).toBe('error');
    expect(fs.existsSync(cached(versions[0]))).toBe(false);
  });
  it('内容与官方摘要一致时可用镜像', async () => {
    serve(good);
    await run(versions[1], sha(good));
    expect(getUpdaterStatus().state).toBe('ready');
  });
  it('没有官方摘要时不使用第三方镜像', async () => {
    const urls = serve(good);
    await run(versions[2], null);
    expect(getUpdaterStatus().state).toBe('error');
    expect(urls).toEqual([`${ORIGIN}pkg.exe`]);
  });
  it('本地已缓存的安装包被改动后不会直接使用', async () => {
    fs.mkdirSync(path.dirname(cached(versions[3])), { recursive: true });
    fs.writeFileSync(cached(versions[3]), bad);
    serve(good);
    await run(versions[3], sha(good));
    expect(getUpdaterStatus().state).toBe('ready');
    expect(sha(fs.readFileSync(cached(versions[3])))).toBe(sha(good));
  });
});

describe('组件安装', () => {
  it('ffmpeg 与固定摘要不符时拒绝，且不留下文件', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(10_000_001))));
    await expect(installFfmpegBinary()).rejects.toThrow(/SHA-256/);
    expect(fs.readdirSync(path.join(dir, 'bin'))).toEqual([]);
  });

  it('yt-dlp 与官方摘要不符时拒绝，且不留下文件', async () => {
    vi.resetModules();
    vi.doMock('./fetch-utils', () => ({
      fetchUpstream: async () => new Response(new Uint8Array(600_000)),
    }));
    const asset = process.platform === 'win32' ? 'yt-dlp.exe' : process.platform === 'darwin' ? 'yt-dlp_macos' : 'yt-dlp';
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({ tag_name: '1', assets: [{ name: asset, digest: `sha256:${'a'.repeat(64)}` }] })));
    const { installOrUpdateYtDlp } = await import('./ytdlp');
    await expect(installOrUpdateYtDlp()).rejects.toThrow(/SHA-256/);
    expect(fs.readdirSync(path.join(dir, 'bin'))).toEqual([]);
    vi.doUnmock('./fetch-utils');
  });
});
