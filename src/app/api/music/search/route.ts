import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchWithSafeRedirects } from '@/lib/fetch-utils';
import { filterOutTrialTracks } from '@/lib/music-filter';
import { cleanBilibiliTitle, type MusicPlatform, type MusicTrack } from '@/lib/music-providers';
import { checkUpstreamAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 实测可用节点：网易云走 Meting 多节点；B站音乐与 Audius 走官方开放接口 */
const NETEASE_METING_NODES = [
  'https://api.injahow.cn/meting/',
  'https://api.i-meto.com/meting/api',
];

interface MetingItem {
  title?: string;
  name?: string;
  author?: string;
  artist?: string;
  url?: string;
  pic?: string;
  lrc?: string;
}

function extractIdFromUrl(url: string, fallback: string): string {
  try {
    const id = new URL(url).searchParams.get('id');
    if (id) return id;
  } catch { /* 忽略 */ }
  return fallback;
}

async function searchMeting(
  nodeBase: string,
  server: Exclude<MusicPlatform, 'radio'>,
  keyword: string
): Promise<MusicTrack[]> {
  const sep = nodeBase.includes('?') ? '&' : '?';
  const url = `${nodeBase}${sep}server=${server}&type=search&id=${encodeURIComponent(keyword)}`;
  const { res } = await fetchWithSafeRedirects(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as MetingItem[];
  if (!Array.isArray(data)) return [];
  return data
    .filter((i) => i && (i.title || i.name) && i.url && !String(i.url).includes('id=undefined'))
    .map((i, idx) => {
      const name = String(i.title || i.name || '').trim();
      const artist = String(i.author || i.artist || '未知歌手').trim();
      const playUrl = String(i.url || '').trim();
      return {
        id: extractIdFromUrl(playUrl, `${server}_${idx}_${name}`),
        name,
        artist,
        album: '',
        source: server,
        coverUrl: typeof i.pic === 'string' ? i.pic : undefined,
        playUrl,
        lrcUrl: typeof i.lrc === 'string' ? i.lrc : undefined,
      };
    });
}

function upgradeHttps(url: string | undefined): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

/** B 站音乐区检索（tids=3 音乐区，无需登录） */
async function searchBilibiliMusic(keyword: string): Promise<MusicTrack[]> {
  try {
    const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&tids=3&page=1`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: 'https://search.bilibili.com/',
        Cookie: 'buvid3=luminatv-12345678-music-search-infoc;',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      code?: number;
      data?: {
        result?: Array<{
          bvid?: string;
          title?: string;
          author?: string;
          typename?: string;
          pic?: string;
        }>;
      };
    };
    if (json?.code !== 0 || !Array.isArray(json.data?.result)) return [];
    return json.data.result
      .filter((r) => r && r.bvid && r.title)
      .slice(0, 16)
      .map((r) => ({
        id: String(r.bvid),
        name: cleanBilibiliTitle(String(r.title || '')),
        artist: String(r.author || 'B站UP主').trim(),
        album: String(r.typename || 'B站音乐').trim(),
        source: 'bilibili' as MusicPlatform,
        coverUrl: upgradeHttps(r.pic),
      }));
  } catch {
    return [];
  }
}

/** Audius 去中心化开放曲库搜索 */
async function searchAudiusMusic(keyword: string): Promise<MusicTrack[]> {
  try {
    const url = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(keyword)}&app_name=LuminaTV&limit=15`;
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(6500),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        title?: string;
        genre?: string;
        user?: { name?: string };
        artwork?: Record<string, string>;
      }>;
    };
    if (!Array.isArray(json?.data)) return [];
    return json.data
      .filter((t) => t && t.id && t.title)
      .map((t) => ({
        id: String(t.id),
        name: String(t.title || '').trim(),
        artist: String(t.user?.name || 'Audius Artist').trim(),
        album: String(t.genre || 'Audius').trim(),
        source: 'audius' as MusicPlatform,
        coverUrl: upgradeHttps(t.artwork?.['480x480'] || t.artwork?.['1000x1000'] || t.artwork?.['150x150']),
      }));
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const sp = new URL(req.url).searchParams;
  const q = (sp.get('q') || '').trim().slice(0, 80);
  const sourceParam = (sp.get('source') || 'all').trim();
  const customApi = (sp.get('api') || '').trim();
  const hasLx = sp.get('hasLx') === '1';

  if (!q) {
    return NextResponse.json({ list: [] });
  }

  let customNode = '';
  if (customApi && /^https?:\/\//.test(customApi)) {
    const verdict = await checkUpstreamAllowed(customApi);
    if (verdict.ok) customNode = customApi;
  }

  const servers: Exclude<MusicPlatform, 'radio'>[] =
    sourceParam === 'all'
      ? ['netease', 'bilibili', 'audius']
      : sourceParam === 'netease' || sourceParam === 'bilibili' || sourceParam === 'audius'
        ? [sourceParam]
        : ['netease'];

  const perServerResults = await Promise.allSettled(
    servers.map(async (server) => {
      if (server === 'bilibili') return searchBilibiliMusic(q);
      if (server === 'audius') return searchAudiusMusic(q);
      if (customNode) {
        try {
          const list = await searchMeting(customNode, server, q);
          if (list.length > 0) return list;
        } catch { /* 回退内置节点 */ }
      }
      for (const node of NETEASE_METING_NODES) {
        try {
          const list = await searchMeting(node, server, q);
          if (list.length > 0) return list;
        } catch {
          // 节点异常自动切换下一个
        }
      }
      return [] as MusicTrack[];
    })
  );

  // 全平台检索时交错合并（保证网易云 / QQ音乐 / 酷狗 / B站音乐 / Audius 均衡露出）
  const buckets = perServerResults.map((r) => (r.status === 'fulfilled' ? r.value : []));
  const merged: MusicTrack[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(0, ...buckets.map((b) => b.length));
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      const item = bucket[i];
      if (!item) continue;
      const k = `${item.name.toLowerCase()}__${item.artist.toLowerCase()}__${item.source}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(item);
    }
  }

  const filtered = await filterOutTrialTracks(merged, { keepVipForLx: hasLx });
  return NextResponse.json({ list: filtered.slice(0, 60) });
}
