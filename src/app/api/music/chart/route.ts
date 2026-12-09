import { NextResponse } from 'next/server';
import { CURATED_RADIO_STATIONS, type MusicTrack } from '@/lib/music-providers';

export const runtime = 'nodejs';

/** 网易云官方榜单歌单 ID（通过 Meting 多节点实时拉取） */
const CHART_PLAYLISTS: Record<string, string> = {
  hot: '3778678',     // 热歌榜
  new: '3779629',     // 新歌榜
  classic: '19723756', // 飙升榜
  west: '2809513713', // 欧美热歌榜
  jpkr: '5059644681', // 日语/韩语榜
};

const METING_NODES = [
  'https://api.injahow.cn/meting/',
  'https://api.i-meto.com/meting/api',
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const type = (sp.get('type') || 'hot').trim();

  if (type === 'radio') {
    return NextResponse.json({ list: CURATED_RADIO_STATIONS });
  }

  const playlistId = CHART_PLAYLISTS[type] || CHART_PLAYLISTS.hot;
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

      const list: MusicTrack[] = raw
        .slice(0, 35)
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
      if (list.length > 0) {
        return NextResponse.json({ list });
      }
    } catch {
      // 故障切换下一个节点
    }
  }

  return NextResponse.json({ list: CURATED_RADIO_STATIONS });
}
