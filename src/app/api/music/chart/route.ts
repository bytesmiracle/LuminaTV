import { NextResponse } from 'next/server';
import { getCache, setCache } from '@/lib/fetch-utils';
import { filterOutTrialTracks } from '@/lib/music-filter';
import { CURATED_RADIO_STATIONS, cleanBilibiliTitle, type MusicTrack } from '@/lib/music-providers';

export const runtime = 'nodejs';

/** 网易云官方榜单歌单 ID（通过 Meting 多节点实时拉取） */
const CHART_PLAYLISTS: Record<string, string> = {
  hot: '3778678',      // 热歌榜
  douyin: '6723173524', // 网络热歌榜 / 抖音热歌（原 2250011882 已停更，现与 QQ 音乐官方抖音榜实时融合）
  new: '3779629',      // 新歌榜
  classic: '19723756', // 飙升榜
  west: '2809513713',  // 欧美热歌榜
  jpkr: '5059644681',  // 日语/韩语榜
};

const METING_NODES = [
  'https://api.injahow.cn/meting/',
  'https://api.i-meto.com/meting/api',
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function upgradeHttps(url: string | undefined): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

async function fetchBilibiliMusicChart(): Promise<MusicTrack[]> {
  try {
    const res = await fetch('https://api.bilibili.com/x/web-interface/ranking/v2?rid=3&type=all', {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      code?: number;
      data?: {
        list?: Array<{
          bvid?: string;
          cid?: number;
          title?: string;
          tname?: string;
          pic?: string;
          owner?: { name?: string };
        }>;
      };
    };
    if (json?.code !== 0 || !Array.isArray(json.data?.list)) return [];
    return json.data.list
      .filter((item) => item && item.bvid && item.title)
      .slice(0, 50)
      .map((item) => ({
        id: item.cid ? `${item.bvid}:${item.cid}` : String(item.bvid),
        name: cleanBilibiliTitle(String(item.title || '')),
        artist: String(item.owner?.name || 'B站音乐人').trim(),
        album: String(item.tname || 'B站音乐区').trim(),
        source: 'bilibili' as const,
        coverUrl: upgradeHttps(item.pic),
      }));
  } catch {
    return [];
  }
}

async function fetchAudiusTrending(genre: string): Promise<MusicTrack[]> {
  try {
    const sp = new URLSearchParams({ app_name: 'LuminaTV', limit: '45' });
    if (genre && genre !== '全部' && genre !== 'All') sp.set('genre', genre);
    const res = await fetch(`https://api.audius.co/v1/tracks/trending?${sp.toString()}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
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
        album: String(t.genre || 'Audius 开放音乐').trim(),
        source: 'audius' as const,
        coverUrl: upgradeHttps(t.artwork?.['480x480'] || t.artwork?.['1000x1000'] || t.artwork?.['150x150']),
      }));
  } catch {
    return [];
  }
}

interface MetingRow {
  name?: string;
  title?: string;
  artist?: string;
  author?: string;
  url?: string;
  pic?: string;
  lrc?: string;
}

function extractId(u: string, fallback: string): string {
  try {
    return new URL(u).searchParams.get('id') || fallback;
  } catch {
    return fallback;
  }
}

async function fetchQqDouyinToplist(keepVipForLx: boolean): Promise<MusicTrack[]> {
  try {
    const res = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        Referer: 'https://y.qq.com/',
      },
      body: JSON.stringify({
        detail: {
          module: 'musicToplist.ToplistInfoServer',
          method: 'GetDetail',
          param: { topId: 60, offset: 0, num: 40 },
        },
      }),
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      detail?: {
        data?: {
          songInfoList?: Array<{
            mid?: string;
            name?: string;
            singer?: Array<{ name?: string }>;
            album?: { mid?: string; name?: string };
            pay?: { pay_play?: number };
          }>;
        };
      };
    };
    const list = data?.detail?.data?.songInfoList ?? [];
    return list
      .filter((s) => s && s.mid && s.name && (keepVipForLx || !s.pay?.pay_play))
      .map((s) => ({
        id: String(s.mid),
        name: String(s.name || '').trim(),
        artist: (s.singer || []).map((x) => x.name).filter(Boolean).join('/') || '未知歌手',
        album: String(s.album?.name || '抖音排行榜').trim(),
        source: 'tencent' as const,
        coverUrl: s.album?.mid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.album.mid}.jpg`
          : undefined,
        isVip: Boolean(s.pay?.pay_play),
      }));
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const type = (sp.get('type') || 'hot').trim();
  const genre = (sp.get('genre') || '').trim();
  const hasLx = sp.get('hasLx') === '1';
  const forceRefresh = sp.get('refresh') === '1';

  if (type === 'radio') {
    return NextResponse.json({ list: CURATED_RADIO_STATIONS });
  }

  if (type === 'bilibili') {
    const cacheKey = 'music-chart-bilibili-v1';
    const cached = forceRefresh ? null : getCache<MusicTrack[]>(cacheKey);
    if (cached && cached.length > 0) return NextResponse.json({ list: cached });
    const list = await fetchBilibiliMusicChart();
    if (list.length > 0) {
      setCache(cacheKey, list, 10 * 60 * 1000);
      return NextResponse.json({ list });
    }
    return NextResponse.json({ list: [] });
  }

  if (type === 'audius') {
    const cacheKey = `music-chart-audius-v1:${genre || 'all'}`;
    const cached = forceRefresh ? null : getCache<MusicTrack[]>(cacheKey);
    if (cached && cached.length > 0) return NextResponse.json({ list: cached });
    const list = await fetchAudiusTrending(genre);
    if (list.length > 0) {
      setCache(cacheKey, list, 10 * 60 * 1000);
      return NextResponse.json({ list });
    }
    return NextResponse.json({ list: [] });
  }

  const cacheKey = `music-chart-full-v3:${type}:${hasLx ? 'lx' : 'std'}`;
  const cached = forceRefresh ? null : getCache<MusicTrack[]>(cacheKey);
  if (cached && cached.length > 0) {
    return NextResponse.json({ list: cached });
  }

  const qqDouyinPromise = type === 'douyin' ? fetchQqDouyinToplist(hasLx) : Promise.resolve<MusicTrack[]>([]);

  const playlistId = CHART_PLAYLISTS[type] || CHART_PLAYLISTS.hot;
  let neteaseList: MusicTrack[] = [];
  for (const node of METING_NODES) {
    try {
      const sep = node.includes('?') ? '&' : '?';
      const res = await fetch(`${node}${sep}server=netease&type=playlist&id=${playlistId}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const raw = (await res.json()) as MetingRow[];
      if (!Array.isArray(raw) || raw.length === 0) continue;

      // 多拉前 100 首再批量剔除 VIP / 付费仅 30 秒试听曲目，确保榜单保留 40 首完整可播曲目
      const candidates: MusicTrack[] = raw
        .slice(0, 100)
        .filter((r) => r && (r.name || r.title) && r.url)
        .map((r, i) => {
          const playUrl = String(r.url || '').trim();
          return {
            id: extractId(playUrl, `chart_${playlistId}_${i}`),
            name: String(r.name || r.title || '').trim(),
            artist: String(r.artist || r.author || '未知歌手').trim(),
            album: '',
            source: 'netease',
            coverUrl: typeof r.pic === 'string' ? r.pic : undefined,
            playUrl,
            lrcUrl: typeof r.lrc === 'string' ? r.lrc : undefined,
          };
        });
      neteaseList = (await filterOutTrialTracks(candidates, { keepVipForLx: hasLx })).slice(0, 40);
      if (neteaseList.length > 0) break;
    } catch {
      // 故障切换下一个节点
    }
  }

  const qqDouyin = await qqDouyinPromise;
  let finalList: MusicTrack[] = neteaseList;
  if (type === 'douyin' && qqDouyin.length > 0) {
    // 融合 QQ 音乐实时抖音排行榜 + 网易云实时网络热歌榜并去重
    const seen = new Set<string>();
    const merged: MusicTrack[] = [];
    for (const t of [...neteaseList, ...qqDouyin]) {
      const key = `${t.name.toLowerCase()}::${t.artist.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(t);
      if (merged.length >= 50) break;
    }
    finalList = merged;
  }

  if (finalList.length > 0) {
    setCache(cacheKey, finalList, 10 * 60 * 1000);
    return NextResponse.json({ list: finalList });
  }

  return NextResponse.json({ list: CURATED_RADIO_STATIONS });
}
