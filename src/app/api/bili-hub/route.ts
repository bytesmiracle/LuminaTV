import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchBiliHubList, normalizeBiliHubCategory } from '@/lib/bili-hub';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const { searchParams } = new URL(req.url);
  const category = normalizeBiliHubCategory(searchParams.get('category'));
  const query = (searchParams.get('q') || '').trim();
  const page = Math.max(1, Number(searchParams.get('page')) || 1);

  try {
    const data = await fetchBiliHubList({ category, query, page });
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'B站精选加载失败' },
      { status: 502 }
    );
  }
}
