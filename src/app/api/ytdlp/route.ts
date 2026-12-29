import { NextResponse } from 'next/server';
import { guardAdminRequest, guardRequest } from '@/lib/api-guard';
import {
  extractWithYtDlp,
  getYtDlpStatus,
  installOrUpdateYtDlp,
  type BrowserCookieSource,
} from '@/lib/ytdlp';

export const runtime = 'nodejs';

function isLocalHostRequest(req: Request): boolean {
  const host = (req.headers.get('host') || '').toLowerCase();
  return host.startsWith('127.0.0.1') || host.startsWith('localhost') || host.startsWith('[::1]');
}

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const status = await getYtDlpStatus();
  return NextResponse.json(status);
}

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  try {
    const body = (await req.json()) as {
      action?: 'install' | 'extract';
      url?: string;
      browserCookies?: BrowserCookieSource;
    };

    // 下载二进制或读取宿主机浏览器 Cookie 仅限本机访问或已验证管理员会话
    const sensitive =
      body.action === 'install' ||
      body.browserCookies === 'edge' ||
      body.browserCookies === 'chrome';
    if (sensitive && !isLocalHostRequest(req)) {
      const adminGuard = guardAdminRequest(req);
      if (adminGuard) return adminGuard;
    }

    if (body.action === 'install') {
      const status = await installOrUpdateYtDlp();
      return NextResponse.json(status);
    }

    if (body.action === 'extract') {
      const cookies: BrowserCookieSource =
        body.browserCookies === 'edge' || body.browserCookies === 'chrome'
          ? body.browserCookies
          : 'none';
      const result = await extractWithYtDlp(body.url || '', cookies);
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: '不支持的操作类型' }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '处理失败' },
      { status: 502 }
    );
  }
}
