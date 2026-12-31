import { NextResponse } from 'next/server';
import { getCache, setCache } from '@/lib/fetch-utils';
import { filterOutTrialTracks } from '@/lib/music-filter';
import { getMetingNodes, getRadioStations } from '@/lib/music-nodes';
import { CURATED_RADIO_STATIONS, cleanBilibiliTitle, type MusicTrack } from '@/lib/music-providers';

export const runtime = 'nodejs';

/**
 * 网易云官方实时榜单 ID（每日/每周更新）：
 * - 音乐榜单：hot(热歌)、soar/classic(飙升)、new(新歌)、rap(说唱)、electronic(电音)、dance(舞曲)、guofeng(国风)
 * - 地区语种：west(欧美)、jp/jpkr(日语)、kr(韩语)
 */
const NETEASE_CHART_PLAYLISTS: Record<string, string> = {
  hot: '3778678',         // 热歌榜
  soar: '19723756',       // 飙升榜
  classic: '19723756',    // 飙升榜（向下兼容旧 key）
  new: '3779629',         // 新歌榜
  rap: '991319590',       // 中文说唱榜
  electronic: '1978921795', // 电音榜
  dance: '6886768100',    // 中文慢摇 DJ 舞曲榜
  guofeng: '5059642708',  // 国风榜
  west: '2809513713',     // 欧美热歌榜
  jp: '5059644681',       // 日语榜
  jpkr: '5059644681',     // 日语榜（向下兼容旧 key）
  kr: '745956260',        // 韩语榜
};

/**
 * QQ 音乐官方实时榜单 topId（纯正官方榜，播放与下载自动匹配全曲音源）：
 * - chinese: 5 (内地华语榜)
 * - cantonese: 59 (香港粤语榜)
 */
const QQ_CHART_TOPIDS: Record<string, { topId: number; label: string }> = {
  chinese: { topId: 5, label: '华语金曲' },
  cantonese: { topId: 59, label: '粤语经典' },
};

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

/** QQ 音乐官方榜单拉取（支持抖音榜 / 华语内地榜 / 香港粤语榜） */
async function fetchQqToplist(topId: number, fallbackAlbum: string): Promise<MusicTrack[]> {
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
          param: { topId, offset: 0, num: 50 },
        },
      }),
      signal: AbortSignal.timeout(7500),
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
      .filter((s) => s && s.mid && s.name)
      .slice(0, 50)
      .map((s) => ({
        id: String(s.mid),
        name: String(s.name || '').trim(),
        artist: (s.singer || []).map((x) => x.name).filter(Boolean).join('/') || '未知歌手',
        album: String(s.album?.name || fallbackAlbum).trim(),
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

/** 酷狗官方抖音热歌榜（rankid=24971，对应 kugou.com/yy/rank/home/1-24971.html，主源；失败回退 52144） */
async function fetchKugouDouyinToplist(rankId = 24971): Promise<MusicTrack[]> {
  try {
    const res = await fetch(
      `http://mobilecdn.kugou.com/api/v3/rank/song?rankid=${rankId}&page=1&pagesize=50&plat=0&version=9108`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(7500) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: {
        info?: Array<{
          hash?: string;
          filename?: string;
          songname?: string;
          remark?: string;
          album_sizable_cover?: string;
          trans_param?: { union_cover?: string };
        }>;
      };
    };
    const list = data?.data?.info ?? [];
    return list
      .filter((s) => s && (s.filename || s.songname))
      .slice(0, 50)
      .map((s, idx) => {
        const raw = String(s.filename || s.songname || '').trim();
        const parts = raw.split(' - ');
        const artist = parts.length > 1 ? parts[0].trim() : '未知歌手';
        const name = (s.songname ? String(s.songname).trim() : '') || (parts.length > 1 ? parts.slice(1).join(' - ').trim() : raw);
        const rawCover = s.album_sizable_cover || s.trans_param?.union_cover || '';
        const coverUrl = rawCover ? upgradeHttps(rawCover.replace(/\{size\}/g, '400')) : undefined;
        return {
          id: String(s.hash || `kugou_dy_${rankId}_${idx}`),
          name,
          artist,
          album: String(s.remark || '酷狗抖音热歌榜').trim(),
          source: 'kugou' as const,
          coverUrl,
        };
      });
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
    const stations = await getRadioStations(forceRefresh);
    return NextResponse.json({ list: stations });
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

  if (type === 'douyin') {
    const cacheKey = 'music-chart-douyin-kugou-v1';
    const cached = forceRefresh ? null : getCache<MusicTrack[]>(cacheKey);
    if (cached && cached.length > 0) return NextResponse.json({ list: cached });
    let list = await fetchKugouDouyinToplist(24971);
    if (list.length === 0) list = await fetchKugouDouyinToplist(52144);
    if (list.length === 0) list = await fetchQqToplist(60, '抖音热歌榜');
    if (list.length > 0) {
      setCache(cacheKey, list, 10 * 60 * 1000);
      return NextResponse.json({ list });
    }
    return NextResponse.json({ list: [] });
  }

  const qqChart = QQ_CHART_TOPIDS[type];
  if (qqChart) {
    const cacheKey = `music-chart-qq-v1:${type}`;
    const cached = forceRefresh ? null : getCache<MusicTrack[]>(cacheKey);
    if (cached && cached.length > 0) return NextResponse.json({ list: cached });
    const list = await fetchQqToplist(qqChart.topId, qqChart.label);
    if (list.length > 0) {
      setCache(cacheKey, list, 10 * 60 * 1000);
      return NextResponse.json({ list });
    }
    return NextResponse.json({ list: [] });
  }

  const cacheKey = `music-chart-full-v5:${type}:${hasLx ? 'lx' : 'std'}`;
  const cached = forceRefresh ? null : getCache<MusicTrack[]>(cacheKey);
  if (cached && cached.length > 0) {
    return NextResponse.json({ list: cached });
  }

  const playlistId = NETEASE_CHART_PLAYLISTS[type] || NETEASE_CHART_PLAYLISTS.hot;
  let neteaseList: MusicTrack[] = [];
  for (const node of getMetingNodes()) {
    try {
      const sep = node.includes('?') ? '&' : '?';
      const res = await fetch(`${node}${sep}server=netease&type=playlist&id=${playlistId}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const raw = (await res.json()) as MetingRow[];
      if (!Array.isArray(raw) || raw.length === 0) continue;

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
      // 保留完整曲目；若过滤后过少（如小众 VIP 较多的榜单），保留原榜让播放端自动走 B 站全曲兜底
      const filtered = await filterOutTrialTracks(candidates, { keepVipForLx: hasLx });
      neteaseList = (filtered.length >= 15 ? filtered : candidates).slice(0, 50);
      if (neteaseList.length > 0) break;
    } catch {
      // 故障切换下一个测活节点
    }
  }

  if (neteaseList.length > 0) {
    setCache(cacheKey, neteaseList, 10 * 60 * 1000);
    return NextResponse.json({ list: neteaseList });
  }

  return NextResponse.json({ list: CURATED_RADIO_STATIONS });
}
