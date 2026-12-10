import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchWithSafeRedirects, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { MusicMvDetail, MusicMvItem, MusicMvQuality } from '@/lib/types';

export type { MusicMvDetail, MusicMvItem, MusicMvQuality };

export const runtime = 'nodejs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NETEASE_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://music.163.com/',
  Accept: 'application/json',
};

const VALID_AREAS = new Set(['内地', '港台', '欧美', '日本', '韩国']);

const AREA_PLAYLIST_IDS: Record<string, string> = {
  内地: '3778678',
  港台: '71385702',
  欧美: '2809513713',
  日本: '60131',
  韩国: '745956260',
};

const AREA_LIVE_QUERY: Record<string, string> = {
  全部: '现场版',
  内地: '演唱会',
  港台: '红馆演唱会',
  欧美: 'Live at',
  日本: '日本Live',
  韩国: '韩国现场',
};

async function fetchNeteaseMvArray(url: string): Promise<MusicMvItem[]> {
  try {
    const res = await fetch(url, { headers: NETEASE_HEADERS, signal: AbortSignal.timeout(7000) });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<Record<string, unknown>>;
      result?: { mvs?: Array<Record<string, unknown>> };
    };
    const rows = json?.data ?? json?.result?.mvs ?? [];
    return rows.map(normalizeMvRow).filter((x): x is MusicMvItem => x !== null);
  } catch {
    return [];
  }
}

async function fetchPlaylistMvItems(playlistId: string): Promise<MusicMvItem[]> {
  try {
    const res = await fetch(`https://music.163.com/api/playlist/detail?id=${encodeURIComponent(playlistId)}`, {
      headers: NETEASE_HEADERS,
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      result?: {
        tracks?: Array<{
          mvid?: number;
          name?: string;
          duration?: number;
          artists?: Array<{ name?: string }>;
          album?: { picUrl?: string; blurPicUrl?: string };
        }>;
      };
    };
    const tracks = json?.result?.tracks ?? [];
    const out: MusicMvItem[] = [];
    for (const t of tracks) {
      if (!t.mvid || t.mvid <= 0 || !t.name) continue;
      out.push({
        id: String(t.mvid),
        name: t.name.trim(),
        artist: (t.artists || []).map((a) => a?.name).filter(Boolean).join(' / ') || '未知歌手',
        coverUrl: String(t.album?.picUrl || t.album?.blurPicUrl || '').trim(),
        playCount: 0,
        durationMs: Number(t.duration ?? 0) || 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function dedupeMvs(lists: MusicMvItem[][]): MusicMvItem[] {
  const seen = new Set<string>();
  const out: MusicMvItem[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

const BR_LABELS: Record<string, string> = {
  '1080': '1080P 蓝光',
  '720': '720P 超清',
  '480': '480P 标清',
  '240': '240P 流畅',
};

function normalizeMvRow(row: Record<string, unknown>): MusicMvItem | null {
  const id = String(row.id ?? '').trim();
  const name = String(row.name ?? '').trim();
  if (!id || !name) return null;
  const artist =
    String(row.artistName ?? '').trim() ||
    (Array.isArray(row.artists)
      ? (row.artists as Array<{ name?: string }>)
          .map((a) => a?.name)
          .filter(Boolean)
          .join(' / ')
      : '') ||
    '未知歌手';
  const coverUrl = String(row.cover || row.imgurl16v9 || row.imgurl || '').trim();
  return {
    id,
    name,
    artist,
    coverUrl,
    playCount: Number(row.playCount ?? 0) || 0,
    durationMs: Number(row.duration ?? 0) || 0,
    briefDesc: typeof row.briefDesc === 'string' && row.briefDesc.trim() ? row.briefDesc.trim() : undefined,
  };
}

async function fetchMvDetail(id: string): Promise<MusicMvDetail | null> {
  const cacheKey = `music-mv-detail:${id}`;
  const cached = getCache<MusicMvDetail>(cacheKey);
  if (cached) return cached;

  const res = await fetch(`https://music.163.com/api/mv/detail?id=${encodeURIComponent(id)}&type=mp4`, {
    headers: NETEASE_HEADERS,
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { code?: number; data?: Record<string, unknown> };
  const d = json?.data;
  if (!d) return null;

  const base = normalizeMvRow(d);
  if (!base) return null;

  const brs = (d.brs && typeof d.brs === 'object' ? d.brs : {}) as Record<string, string>;
  const qualities: MusicMvQuality[] = Object.entries(brs)
    .filter(([, u]) => typeof u === 'string' && /^https?:\/\//i.test(u))
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .map(([br, url]) => ({
      br,
      label: BR_LABELS[br] || `${br}P`,
      url,
    }));

  const detail: MusicMvDetail = {
    ...base,
    publishTime: typeof d.publishTime === 'string' ? d.publishTime : undefined,
    desc: typeof d.desc === 'string' && d.desc.trim() ? d.desc.trim() : base.briefDesc,
    qualities,
  };

  if (qualities.length > 0) {
    setCache(cacheKey, detail, 15 * 60 * 1000);
  }
  return detail;
}

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const { searchParams } = new URL(req.url);
  const id = (searchParams.get('id') || '').trim();
  const stream = searchParams.get('stream') === '1';

  // 1) 同源代理播放 / 下载 MP4（支持 Range 拖动进度条，解决 HTTP 混装与防盗链）
  if (stream && id) {
    const requestedBr = (searchParams.get('br') || '').trim();
    const download = searchParams.get('download') === '1';
    const title = (searchParams.get('title') || `MV-${id}`).trim();
    try {
      const detail = await fetchMvDetail(id);
      if (!detail || detail.qualities.length === 0) {
        return NextResponse.json({ error: '未获取到可播 MV 视频流' }, { status: 404 });
      }
      const chosen =
        (requestedBr ? detail.qualities.find((q) => q.br === requestedBr) : null) || detail.qualities[0];

      const verdict = await checkUpstreamAllowed(chosen.url);
      if (!verdict.ok) {
        return NextResponse.json({ error: '视频流地址受限' }, { status: 403 });
      }

      const fwdHeaders: Record<string, string> = {
        'User-Agent': UA,
        Referer: 'https://music.163.com/',
      };
      const range = req.headers.get('range');
      if (range) fwdHeaders.Range = range;

      const { res: upstream } = await fetchWithSafeRedirects(chosen.url, {
        headers: fwdHeaders,
        signal: req.signal,
      });
      if (!upstream.ok && upstream.status !== 206) {
        return NextResponse.json({ error: `视频流拉取失败 (${upstream.status})` }, { status: 502 });
      }

      const outHeaders = new Headers();
      outHeaders.set('Content-Type', upstream.headers.get('content-type') || 'video/mp4');
      const cl = upstream.headers.get('content-length');
      if (cl) outHeaders.set('Content-Length', cl);
      const cr = upstream.headers.get('content-range');
      if (cr) outHeaders.set('Content-Range', cr);
      outHeaders.set('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
      outHeaders.set('Cache-Control', 'public, max-age=1800');
      if (download) {
        const safeName = title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || `mv-${id}`;
        outHeaders.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}.mp4`);
      }

      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        return new Response(null, { status: 499 });
      }
      return NextResponse.json({ error: 'MV 视频流连接失败' }, { status: 502 });
    }
  }

  // 2) MV 详情（返回 1080P/720P/480P 多清晰度档位）
  if (id) {
    try {
      const detail = await fetchMvDetail(id);
      if (!detail) {
        return NextResponse.json({ error: '未找到该 MV 详情' }, { status: 404 });
      }
      return NextResponse.json(detail);
    } catch {
      return NextResponse.json({ error: '获取 MV 详情失败' }, { status: 502 });
    }
  }

  // 3) MV 列表（分地区精准聚合 / 热门排行 / 最新上线 / 现场 Live / 官方出品 / 关键词搜索）
  const mode = (searchParams.get('mode') || 'all').trim();
  const area = (searchParams.get('area') || '全部').trim();
  const q = (searchParams.get('q') || '').trim();
  const limit = Math.min(48, Math.max(6, Number(searchParams.get('limit')) || 36));
  const offset = Math.max(0, Math.floor(Number(searchParams.get('offset')) || 0));

  const cacheKey = `music-mv-list-v3:${mode}:${area}:${q}:${limit}:${offset}`;
  const cached = getCache<{ list: MusicMvItem[]; hasMore: boolean; total?: number }>(cacheKey);
  if (cached) {
    return NextResponse.json({ ...cached, offset });
  }

  try {
    // A. 搜索与官方出品、全部热门(无地区限制)直接走分页接口
    if (mode === 'search' && q) {
      const url = `https://music.163.com/api/search/get?s=${encodeURIComponent(q)}&type=1004&limit=${limit}&offset=${offset}`;
      const res = await fetch(url, { headers: NETEASE_HEADERS, signal: AbortSignal.timeout(8000) });
      const json = res.ok
        ? ((await res.json()) as { result?: { mvs?: Array<Record<string, unknown>>; mvCount?: number } })
        : {};
      const list = (json?.result?.mvs ?? []).map(normalizeMvRow).filter((x): x is MusicMvItem => x !== null);
      const total = json?.result?.mvCount;
      const hasMore = total != null ? offset + list.length < total : list.length >= Math.min(limit, 20);
      const payload = { list, hasMore, total };
      if (list.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
      return NextResponse.json({ ...payload, offset });
    }

    if (mode === 'exclusive') {
      const res = await fetch(
        `https://music.163.com/api/mv/exclusive/rcmd?limit=${limit}&offset=${offset}`,
        { headers: NETEASE_HEADERS, signal: AbortSignal.timeout(8000) }
      );
      const json = res.ok
        ? ((await res.json()) as { data?: Array<Record<string, unknown>>; hasMore?: boolean; count?: number })
        : {};
      const list = (json?.data ?? []).map(normalizeMvRow).filter((x): x is MusicMvItem => x !== null);
      const hasMore = typeof json?.hasMore === 'boolean' ? json.hasMore : list.length >= limit;
      const payload = { list, hasMore, total: json?.count };
      if (list.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
      return NextResponse.json({ ...payload, offset });
    }

    if (mode === 'toplist') {
      const url = `https://music.163.com/api/mv/toplist?limit=${limit}&offset=${offset}${VALID_AREAS.has(area) ? `&area=${encodeURIComponent(area)}` : ''}`;
      const res = await fetch(url, { headers: NETEASE_HEADERS, signal: AbortSignal.timeout(8000) });
      const json = res.ok
        ? ((await res.json()) as { data?: Array<Record<string, unknown>>; hasMore?: boolean })
        : {};
      const list = (json?.data ?? []).map(normalizeMvRow).filter((x): x is MusicMvItem => x !== null);
      const hasMore = typeof json?.hasMore === 'boolean' ? json.hasMore : offset + list.length < 50 && list.length > 0;
      const payload = { list, hasMore, total: 50 };
      if (list.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
      return NextResponse.json({ ...payload, offset });
    }

    if (mode === 'live') {
      const liveQ = AREA_LIVE_QUERY[area] || AREA_LIVE_QUERY['全部'];
      const url = `https://music.163.com/api/search/get?s=${encodeURIComponent(liveQ)}&type=1004&limit=${limit}&offset=${offset}`;
      const res = await fetch(url, { headers: NETEASE_HEADERS, signal: AbortSignal.timeout(8000) });
      const json = res.ok
        ? ((await res.json()) as { result?: { mvs?: Array<Record<string, unknown>>; mvCount?: number } })
        : {};
      const list = (json?.result?.mvs ?? []).map(normalizeMvRow).filter((x): x is MusicMvItem => x !== null);
      const total = json?.result?.mvCount;
      const hasMore = total != null ? offset + list.length < total : list.length >= Math.min(limit, 20);
      const payload = { list, hasMore, total };
      if (list.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
      return NextResponse.json({ ...payload, offset });
    }

    if (mode === 'first') {
      // /api/mv/first 原生严格支持内地/港台/欧美/日本/韩国（/api/mv/all 忽略 area 参数）
      const url = `https://music.163.com/api/mv/first?limit=50${VALID_AREAS.has(area) ? `&area=${encodeURIComponent(area)}` : ''}`;
      const allFirst = await fetchNeteaseMvArray(url);
      const sliced = allFirst.slice(offset, offset + limit);
      const payload = { list: sliced, hasMore: offset + sliced.length < allFirst.length, total: allFirst.length };
      if (sliced.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
      return NextResponse.json({ ...payload, offset });
    }

    // mode === 'all'：
    // - 全部地区：使用全库 5,000+ /api/mv/all 完整分页
    // - 指定地区（内地/港台/欧美/日本/韩国）：因 /api/mv/all 忽略 area，组合该地区 mv/toplist + mv/first + 榜单关联 MV（去重可达 80~150+ 部）
    if (!VALID_AREAS.has(area)) {
      const res = await fetch(
        `https://music.163.com/api/mv/all?area=${encodeURIComponent('全部')}&type=${encodeURIComponent('全部')}&order=${encodeURIComponent('最热')}&limit=${limit}&offset=${offset}`,
        { headers: NETEASE_HEADERS, signal: AbortSignal.timeout(8000) }
      );
      const json = res.ok
        ? ((await res.json()) as { data?: Array<Record<string, unknown>>; hasMore?: boolean; count?: number })
        : {};
      const list = (json?.data ?? []).map(normalizeMvRow).filter((x): x is MusicMvItem => x !== null);
      const total = json?.count;
      const hasMore = typeof json?.hasMore === 'boolean' ? json.hasMore : list.length >= limit;
      const payload = { list, hasMore, total };
      if (list.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
      return NextResponse.json({ ...payload, offset });
    }

    const poolCacheKey = `music-mv-area-pool-v1:${area}`;
    let pool = getCache<MusicMvItem[]>(poolCacheKey);
    if (!pool) {
      const plId = AREA_PLAYLIST_IDS[area];
      const [topList, firstList, plList] = await Promise.all([
        fetchNeteaseMvArray(`https://music.163.com/api/mv/toplist?limit=50&area=${encodeURIComponent(area)}`),
        fetchNeteaseMvArray(`https://music.163.com/api/mv/first?limit=50&area=${encodeURIComponent(area)}`),
        plId ? fetchPlaylistMvItems(plId) : Promise.resolve([]),
      ]);
      pool = dedupeMvs([topList, firstList, plList]);
      if (pool.length > 0) {
        setCache(poolCacheKey, pool, 15 * 60 * 1000);
      }
    }
    const sliced = pool.slice(offset, offset + limit);
    const payload = { list: sliced, hasMore: offset + sliced.length < pool.length, total: pool.length };
    if (sliced.length > 0) setCache(cacheKey, payload, 10 * 60 * 1000);
    return NextResponse.json({ ...payload, offset });
  } catch {
    return NextResponse.json({ list: [], hasMore: false, offset });
  }
}
