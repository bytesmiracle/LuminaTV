import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import {
  normalizeRecapCategory,
  normalizeRecapDuration,
  normalizeRecapSort,
  searchBiliRecaps,
} from '@/lib/recap-bili';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const denied = await guardRequest(req);
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const category = normalizeRecapCategory(searchParams.get('category'));
  const duration = normalizeRecapDuration(searchParams.get('duration'));
  const order = normalizeRecapSort(searchParams.get('order'));
  const query = (searchParams.get('q') || '').trim().slice(0, 60);
  const page = Math.max(1, Math.min(20, Number.parseInt(searchParams.get('page') || '1', 10) || 1));
  const filterAdult = searchParams.get('filterAdult') !== '0';

  try {
    const data = await searchBiliRecaps({
      category,
      duration,
      order,
      query,
      page,
      filterAdult,
      signal: req.signal,
    });
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'private, max-age=120' },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '剧集速看加载失败';
    return jsonError(message, 502);
  }
}
