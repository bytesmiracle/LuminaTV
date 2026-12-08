import { NextResponse } from 'next/server';
import { isPasswordConfigured, isSettingsOnlyAuth, sessionFromCookieHeader } from './auth';

/** 严格管理员守卫（设置/发布等敏感接口）：始终校验密码与会话 */
export function guardAdminRequest(req: Request): NextResponse | null {
  if (!isPasswordConfigured()) {
    return NextResponse.json(
      { error: '服务器未设置 PASSWORD 环境变量' },
      { status: 503 }
    );
  }
  if (!sessionFromCookieHeader(req.headers.get('cookie'))) {
    return NextResponse.json({ error: '未登录' }, { status: 401 });
  }
  return null;
}

/** API Route 共享守卫：观影接口在 AUTH_MODE=settings 下免登录直通，其余模式保持全站鉴权 */
export function guardRequest(req: Request): NextResponse | null {
  if (isSettingsOnlyAuth()) return null;
  return guardAdminRequest(req);
}

export function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}
