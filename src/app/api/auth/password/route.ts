import { NextResponse } from 'next/server';
import { guardAdminRequest, jsonError } from '@/lib/api-guard';
import { checkPassword, SESSION_COOKIE, signSession } from '@/lib/auth';
import { updateEnvFile } from '@/lib/env-file';

export const runtime = 'nodejs';

const MIN_PASSWORD_LEN = 4;
const MAX_PASSWORD_LEN = 128;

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
  delete process.env.PASSWORD_AUTO_GENERATED;
  const { token, expiresAt } = signSession();
  // 只读容器文件系统写不进去时 persisted=false，当前进程内仍即时生效
  const persisted = await updateEnvFile({ PASSWORD: newPassword, PASSWORD_AUTO_GENERATED: null });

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
