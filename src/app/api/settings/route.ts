import { NextResponse } from 'next/server';
import { isPasswordConfigured, isSettingsOnlyAuth, sessionFromCookieHeader } from '@/lib/auth';
import { isTrustedLocalRequest } from '@/lib/local-request';
import { getHideLanGuestSettings, readServerSettings, writeServerSettings } from '@/lib/server-settings';

export const runtime = 'nodejs';

/** 读取服务端共享配置（局域网访客与管理员均可按当前权限读取） */
export async function GET(req: Request) {
  const passwordRequired = isPasswordConfigured();
  const settingsOnlyAuth = isSettingsOnlyAuth();
  const verified = passwordRequired && sessionFromCookieHeader(req.headers.get('cookie'));

  if (passwordRequired && !settingsOnlyAuth && !verified) {
    return NextResponse.json({ error: '需要登录' }, { status: 401 });
  }

  return NextResponse.json({
    settings: readServerSettings(),
    isLocal: isTrustedLocalRequest(req),
    hideLanGuestSettings: getHideLanGuestSettings(),
  });
}

/** 写入服务端共享配置（仅已验证密码的管理员，或无密码时的本机可写，局域网访客严格拒绝） */
export async function POST(req: Request) {
  const passwordRequired = isPasswordConfigured();
  const verified = passwordRequired && sessionFromCookieHeader(req.headers.get('cookie'));
  const isLocal = isTrustedLocalRequest(req);

  if (passwordRequired) {
    if (!verified) {
      return NextResponse.json({ error: '仅管理员验证密码后可保存服务端配置' }, { status: 401 });
    }
  } else if (!isLocal) {
    return NextResponse.json({ error: '局域网访客无权修改服务端配置' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }

  const saved = writeServerSettings(body);
  return NextResponse.json({ ok: true, settings: saved });
}
