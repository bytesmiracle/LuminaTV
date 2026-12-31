import { NextResponse } from 'next/server';
import { guardAdminRequest, guardRequest } from '@/lib/api-guard';
import { isSettingsOnlyAuth } from '@/lib/auth';
import { isTrustedLocalRequest } from '@/lib/local-request';
import {
  applyUpdateAndRestart,
  checkForUpdates,
  detectInstallTarget,
  getUpdaterStatus,
  triggerPendingDownload,
} from '@/lib/auto-updater';

export const runtime = 'nodejs';

/**
 * GET /api/updater
 * - 返回当前自动更新状态（含新版本号、后台预下载进度、是否就绪）
 * - 自动按 30 分钟缓存策略触发后台检查；传 ?force=1 强制立即检查
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const url = new URL(req.url);
  const force = url.searchParams.get('force') === '1';
  const idle = url.searchParams.get('idle') !== '0';
  const current = getUpdaterStatus();
  if (current.state === 'available' && idle) {
    return NextResponse.json(triggerPendingDownload());
  }
  if (force || current.state === 'idle' || (current.checkedAt && Date.now() - current.checkedAt > 30 * 60 * 1000)) {
    const updated = await checkForUpdates(force, { allowDownload: idle || force });
    return NextResponse.json(updated);
  }
  return NextResponse.json(current);
}

/**
 * POST /api/updater
 * - { action: 'check' }：强制检查并启动后台下载
 * - { action: 'apply' }：使用已预下载好的安装包自我更新并重启应用（桌面端本机环回直通，局域网仍需管理员权限）
 */
export async function POST(req: Request) {
  const allowLocalDesktop =
    isSettingsOnlyAuth() && detectInstallTarget().canSelfUpdate && isTrustedLocalRequest(req);
  if (!allowLocalDesktop) {
    const guarded = guardAdminRequest(req);
    if (guarded) return guarded;
  }
  let body: { action?: string } = {};
  try {
    body = (await req.json()) as { action?: string };
  } catch {
    body = {};
  }

  if (body.action === 'apply') {
    const result = await applyUpdateAndRestart();
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  }

  if (body.action === 'download') {
    const status = triggerPendingDownload();
    if (status.state === 'idle' || status.state === 'error') {
      return NextResponse.json(await checkForUpdates(true, { allowDownload: true }));
    }
    return NextResponse.json(status);
  }

  const status = await checkForUpdates(true, { allowDownload: true });
  return NextResponse.json(status);
}
