import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { fetchBiliRecapDetail, isValidBvid } from '@/lib/recap-bili';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const denied = await guardRequest(req);
  if (denied) return denied;

  const bvid = (new URL(req.url).searchParams.get('bvid') || '').trim();
  if (!isValidBvid(bvid)) {
    return jsonError('缺少有效的 bvid 参数', 400);
  }

  try {
    const detail = await fetchBiliRecapDetail(bvid, req.signal);
    return NextResponse.json(detail, {
      headers: { 'Cache-Control': 'private, max-age=300' },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '获取剧集速看详情失败';
    return jsonError(message, 502);
  }
}
