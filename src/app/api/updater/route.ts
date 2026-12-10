import { NextResponse } from 'next/server';
import { guardAdminRequest, guardRequest } from '@/lib/api-guard';
import { applyUpdateAndRestart, checkForUpdates, getUpdaterStatus } from '@/lib/auto-updater';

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
  const current = getUpdaterStatus();
  if (force || current.state === 'idle' || (current.checkedAt && Date.now() - current.checkedAt > 30 * 60 * 1000)) {
    const updated = await checkForUpdates(force);
    return NextResponse.json(updated);
  }
  return NextResponse.json(current);
}

/**
 * POST /api/updater
 * - { action: 'check' }：强制检查并启动后台下载
 * - { action: 'apply' }：使用已预下载好的安装包自我更新并重启应用（仅管理员）
 */
export async function POST(req: Request) {
  const guarded = guardAdminRequest(req);
  if (guarded) return guarded;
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

  const status = await checkForUpdates(true);
  return NextResponse.json(status);
}
