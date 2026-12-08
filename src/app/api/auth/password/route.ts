import fs from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { guardAdminRequest, jsonError } from '@/lib/api-guard';
import { checkPassword, SESSION_COOKIE, signSession } from '@/lib/auth';

export const runtime = 'nodejs';

const MIN_PASSWORD_LEN = 4;
const MAX_PASSWORD_LEN = 128;

/**
 * 将新密码写回 .env（优先使用启动器透传的 LUMINA_ENV_FILE，回退至当前工作目录 .env）。
 * 若运行在只读容器文件系统，返回 persisted=false 而不报错，当前进程内仍即时生效。
 */
async function persistPasswordToEnv(newPassword: string): Promise<boolean> {
  const envPath = (process.env.LUMINA_ENV_FILE || '').trim() || path.join(process.cwd(), '.env');
  try {
    let content = '';
    try {
      content = await fs.readFile(envPath, 'utf8');
    } catch {
      // 文件尚不存在则新建
    }
    const safeVal = /[\s#"']/.test(newPassword)
      ? JSON.stringify(newPassword)
      : newPassword;
    const lines = content ? content.split(/\r?\n/) : [];
    let replaced = false;
    const updated = lines.map((line) => {
      if (/^\s*(export\s+)?PASSWORD\s*=/.test(line)) {
        replaced = true;
        return `PASSWORD=${safeVal}`;
      }
      return line;
    });
    if (!replaced) {
      updated.unshift(`PASSWORD=${safeVal}`);
    }
    await fs.writeFile(envPath, updated.join('\n').replace(/\n*$/, '\n'), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const guarded = guardAdminRequest(req);
  if (guarded) return guarded;

  let body: { currentPassword?: unknown; newPassword?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonError('请求格式错误', 400);
  }

  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  if (!currentPassword || !checkPassword(currentPassword)) {
    return jsonError('当前密码不正确', 401);
  }
  if (newPassword.length < MIN_PASSWORD_LEN || newPassword.length > MAX_PASSWORD_LEN) {
    return jsonError(`新密码长度需在 ${MIN_PASSWORD_LEN} 到 ${MAX_PASSWORD_LEN} 位之间`, 400);
  }
  if (/[\r\n]/.test(newPassword)) {
    return jsonError('新密码不能包含换行符', 400);
  }
  if (newPassword === currentPassword) {
    return jsonError('新密码不能与当前密码相同', 400);
  }

  // 1. 立即更新当前进程密码，并重新签发会话 Cookie（避免改完密码立刻掉线）
  process.env.PASSWORD = newPassword;
  const { token, expiresAt } = signSession();
  const persisted = await persistPasswordToEnv(newPassword);

  const res = NextResponse.json({
    success: true,
    persisted,
    message: persisted
      ? '密码已修改并永久保存'
      : '密码已在当前会话生效（部署目录不可写，重启后请同步更新环境变量 PASSWORD）',
  });
  const secure = process.env.COOKIE_SECURE === 'true'
    ? true
    : process.env.COOKIE_SECURE === 'false'
      ? false
      : (req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https');
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    expires: new Date(expiresAt),
  });
  return res;
}
