import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkPassword, isPasswordConfigured, SESSION_COOKIE, signSession } from './auth';
import { AUTO_PASSWORD, ensureInitialPassword } from './initial-password';

vi.mock('./local-request', () => ({ isTrustedLocalRequest: (r: Request) => r.headers.get('x-test-local') === '1' }));
import { GET as status } from '@/app/api/status/route';
import { POST as changePassword } from '@/app/api/auth/password/route';

let dir: string;
let file: string;
const KEYS = ['PASSWORD', 'PASSWORD_AUTO_GENERATED', 'LUMINA_ENV_FILE'] as const;
let saved: Record<string, string | undefined>;
const statusOf = async (local: boolean) =>
  (await status(new Request('http://127.0.0.1/api/status', { headers: local ? { 'x-test-local': '1' } : {} }))).json();

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-pw-'));
  file = path.join(dir, '.env');
  fs.writeFileSync(file, `# head\nPASSWORD=${AUTO_PASSWORD}\nAUTH_MODE=settings\n`);
  process.env.LUMINA_ENV_FILE = file;
  process.env.PASSWORD = AUTO_PASSWORD;
  delete process.env.PASSWORD_AUTO_GENERATED;
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('安装包首次启动的初始密码', () => {
  it('占位符本身永远不能当密码登录', () => {
    expect(isPasswordConfigured()).toBe(false);
    expect(checkPassword(AUTO_PASSWORD)).toBe(false);
  });

  it('生成随机密码并写回配置，其他配置保持不变', async () => {
    await ensureInitialPassword();
    const pw = process.env.PASSWORD!;
    expect(pw).toMatch(/^[a-zA-Z0-9]{12}$/);
    expect(checkPassword(pw)).toBe(true);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain(`PASSWORD=${pw}\n`);
    expect(text).toContain('# head\n');
    expect(text).toContain('AUTH_MODE=settings\n');
  });

  it('每次安装得到的密码不同', async () => {
    await ensureInitialPassword();
    const first = process.env.PASSWORD;
    process.env.PASSWORD = AUTO_PASSWORD;
    await ensureInitialPassword();
    expect(process.env.PASSWORD).not.toBe(first);
  });

  it('不改动用户已有的密码', async () => {
    process.env.PASSWORD = 'my-own-password';
    const before = fs.readFileSync(file, 'utf8');
    await ensureInitialPassword();
    expect(process.env.PASSWORD).toBe('my-own-password');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('初始密码只告诉本机窗口，修改后不再提示', async () => {
    await ensureInitialPassword();
    const pw = process.env.PASSWORD!;
    expect((await statusOf(true)).initialPassword).toBe(pw);
    const remote = await statusOf(false);
    expect(JSON.stringify(remote)).not.toContain(pw);
    expect(remote.initialPasswordActive).toBe(true);

    const res = await changePassword(
      new Request('http://127.0.0.1/', {
        method: 'POST',
        headers: { cookie: `${SESSION_COOKIE}=${signSession().token}` },
        body: JSON.stringify({ currentPassword: pw, newPassword: 'changed-pass' }),
      })
    );
    expect(res.status).toBe(200);
    const after = await statusOf(true);
    expect(after.initialPassword).toBeUndefined();
    expect(after.initialPasswordActive).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('PASSWORD_AUTO_GENERATED');
  });
});

describe('打包前的配置清理', () => {
  const script = path.resolve(__dirname, '../../scripts/prepare-package-env.mjs');
  const run = () => execFileSync(process.execPath, [script, dir], { stdio: 'pipe' });

  it('去掉开发机的密码与密钥，保留其余配置', () => {
    fs.mkdirSync(path.join(dir, '.next/server'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.next/server/instrumentation.js'), '');
    fs.writeFileSync(file, 'PASSWORD=dev-secret\r\nexport PROXY_SECRET=dev-key\r\nPASSWORD_AUTO_GENERATED=1\r\nAUTH_MODE=settings\r\n');
    run();
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toMatch(/dev-secret|dev-key|AUTO_GENERATED/);
    expect(text).toContain(`PASSWORD=${AUTO_PASSWORD}`);
    expect(text).toContain('AUTH_MODE=settings');
  });

  it('旧版程序不支持自动生成密码时中止打包', () => {
    expect(run).toThrow();
  });
});

it('仓库内的安装包配置与文档不含固定密码', () => {
  const root = path.resolve(__dirname, '../..');
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
  expect(read('.github/workflows/build-macos-dmg.yml').match(/^\s*PASSWORD=(.*)$/m)?.[1]).toBe(AUTO_PASSWORD);
  expect(read('.env.example').match(/^PASSWORD=(.*)$/m)?.[1].trim()).toBe('');
  for (const p of ['README.md', 'desktop/macos/build-dmg.sh', 'src/components/source-manager.tsx']) {
    expect(read(p), p).not.toMatch(/默认[^\n]{0,8}密码为|默认 \d{4,}/);
  }
  for (const p of ['desktop/macos/build-dmg.sh', 'desktop/windows/build-setup.ps1']) {
    expect(read(p), p).toContain('prepare-package-env.mjs');
  }
});
