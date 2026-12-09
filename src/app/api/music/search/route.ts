import { NextResponse } from 'next/server';
import type { MusicPlatform, MusicTrack } from '@/lib/music-providers';
import { checkUpstreamAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 实测可用的公开 Meting 聚合节点（按优先级自动故障转移） */
const METING_NODES = [
  'https://api.i-meto.com/meting/api',
  'https://api.injahow.cn/meting/',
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
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as MetingItem[];
  if (!Array.isArray(data)) return [];
  return data
    .filter((i) => i && (i.title || i.name) && i.url)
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

async function searchItunesFallback(keyword: string): Promise<MusicTrack[]> {
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(keyword)}&media=music&entity=song&limit=20&country=CN`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{
        trackId?: number;
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        artworkUrl100?: string;
        previewUrl?: string;
      }>;
    };
    return (data.results || [])
      .filter((r) => r.trackId && r.trackName && r.previewUrl)
      .map((r) => ({
        id: String(r.trackId),
        name: String(r.trackName),
        artist: String(r.artistName || '未知歌手'),
        album: String(r.collectionName || ''),
        source: 'netease' as MusicPlatform,
        coverUrl: r.artworkUrl100?.replace('100x100', '300x300'),
        playUrl: r.previewUrl,
      }));
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const q = (sp.get('q') || '').trim().slice(0, 80);
  const sourceParam = (sp.get('source') || 'all').trim();
  const customApi = (sp.get('api') || '').trim();

  if (!q) {
    return NextResponse.json({ list: [] });
  }

  const nodes: string[] = [];
  if (customApi && /^https?:\/\//.test(customApi)) {
    const verdict = await checkUpstreamAllowed(customApi);
    if (verdict.ok) nodes.push(customApi);
  }
  nodes.push(...METING_NODES);

  const servers: Exclude<MusicPlatform, 'radio'>[] =
    sourceParam === 'all'
      ? ['netease', 'tencent']
      : sourceParam === 'netease' || sourceParam === 'tencent' || sourceParam === 'kugou' || sourceParam === 'kuwo'
        ? [sourceParam]
        : ['netease'];

  const merged: MusicTrack[] = [];
  const seen = new Set<string>();

  for (const server of servers) {
    for (const node of nodes) {
      try {
        const list = await searchMeting(node, server, q);
        if (list.length > 0) {
          for (const item of list) {
            const k = `${item.name.toLowerCase()}__${item.artist.toLowerCase()}__${item.source}`;
            if (seen.has(k)) continue;
            seen.add(k);
            merged.push(item);
          }
          break;
        }
      } catch {
        // 节点异常自动切换下一个 Meting 节点
      }
    }
  }

  // 所有 Meting 节点都未命中时，自动回退 Apple Music 官方接口兜底
  if (merged.length === 0) {
    const fallback = await searchItunesFallback(q);
    merged.push(...fallback);
  }

  return NextResponse.json({ list: merged.slice(0, 40) });
}
