import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { sampleSystemIdle } from '@/lib/cpu-idle';

export const runtime = 'nodejs';

/**
 * 返回宿主机实时 CPU 与内存闲置状态，供客户端（尤其是最小化到系统托盘后）
 * 仅在 CPU 真正闲置时执行后台预缓存与测速任务，高负载时自动让路。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  return NextResponse.json(sampleSystemIdle(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
