import { NextResponse } from 'next/server';
import { filterOutTrialTracks } from '@/lib/music-filter';
import type { MusicTrack } from '@/lib/music-providers';
import type { MusicAlbum } from '@/lib/types';

export type { MusicAlbum };
export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchItunesJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function fetchArtistMetingTracks(artistName: string): Promise<MusicTrack[]> {
  try {
    const res = await fetch(
      `https://api.i-meto.com/meting/api?server=netease&type=search&id=${encodeURIComponent(artistName)}`,
      { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as Array<{
      title?: string;
      name?: string;
      author?: string;
      artist?: string;
      url?: string;
      pic?: string;
      lrc?: string;
    }>;
    if (!Array.isArray(data)) return [];
    const rowsList = data
      .filter((i) => i && (i.title || i.name) && i.url)
      .slice(0, 40)
      .map((i, idx) => {
        const playUrl = String(i.url || '');
        let id = `artist_${idx}`;
        try {
          id = new URL(playUrl).searchParams.get('id') || id;
        } catch { /* 忽略 */ }
        return {
          id,
          name: String(i.title || i.name || '').trim(),
          artist: String(i.author || i.artist || artistName).trim(),
          album: '',
          source: 'netease' as const,
          coverUrl: typeof i.pic === 'string' ? i.pic : undefined,
          playUrl,
          lrcUrl: typeof i.lrc === 'string' ? i.lrc : undefined,
        };
      });
    return (await filterOutTrialTracks(rowsList)).slice(0, 20);
  } catch {
    return [];
  }
}

/**
 * 歌手主页 & 专辑详情接口：
 * - ?type=artist&name=周杰伦  -> 返回该歌手的所有高清专辑 + 热门单曲
 * - ?type=album&id=123456    -> 返回该专辑 600x600 封面元数据 + 完整曲目表
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const type = (sp.get('type') || 'artist').trim();

  if (type === 'album') {
    const id = (sp.get('id') || '').trim();
    if (!id) return NextResponse.json({ error: '缺少专辑 ID' }, { status: 400 });

    const data = await fetchItunesJson(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&entity=song&country=CN&lang=zh_cn`
    );
    const rows = Array.isArray(data?.results) ? (data.results as Array<Record<string, unknown>>) : [];
    const col = rows.find((r) => r.wrapperType === 'collection');
    if (!col) return NextResponse.json({ error: '未找到该专辑信息' }, { status: 404 });

    const album: MusicAlbum = {
      id: String(col.collectionId || id),
      name: String(col.collectionName || '未知专辑'),
      artist: String(col.artistName || '未知歌手'),
      coverUrl: String(col.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      releaseYear: String(col.releaseDate || '').slice(0, 4),
      genre: typeof col.primaryGenreName === 'string' ? col.primaryGenreName : undefined,
      trackCount: Number(col.trackCount || 0),
    };

    const tracks: MusicTrack[] = rows
      .filter((r) => r.wrapperType === 'track' && r.trackName)
      .map((r) => ({
        id: String(r.trackId || ''),
        name: String(r.trackName || '').trim(),
        artist: String(r.artistName || album.artist).trim(),
        album: album.name,
        source: 'netease',
        coverUrl: String(r.artworkUrl100 || col.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
        // 优先经由 /api/music/url 按歌名+歌手匹配完整高品流，previewUrl 作无版权兜底
        playUrl: typeof r.previewUrl === 'string' ? r.previewUrl : undefined,
      }));

    return NextResponse.json({ album, tracks });
  }

  // type === 'artist'
  const name = (sp.get('name') || '').trim().slice(0, 60);
  if (!name) return NextResponse.json({ albums: [], topTracks: [] });

  const [albumData, topTracks] = await Promise.all([
    fetchItunesJson(
      `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&media=music&entity=album&limit=24&country=CN&lang=zh_cn`
    ),
    fetchArtistMetingTracks(name),
  ]);

  const rawAlbums = Array.isArray(albumData?.results) ? (albumData.results as Array<Record<string, unknown>>) : [];
  const seen = new Set<string>();
  const albums: MusicAlbum[] = [];
  for (const r of rawAlbums) {
    if (!r.collectionId || !r.collectionName) continue;
    const key = String(r.collectionName).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    albums.push({
      id: String(r.collectionId),
      name: String(r.collectionName),
      artist: String(r.artistName || name),
      coverUrl: String(r.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      releaseYear: String(r.releaseDate || '').slice(0, 4),
      genre: typeof r.primaryGenreName === 'string' ? r.primaryGenreName : undefined,
      trackCount: Number(r.trackCount || 0),
    });
  }

  return NextResponse.json({
    artist: name,
    coverUrl: albums[0]?.coverUrl || topTracks[0]?.coverUrl || '',
    albums: albums.slice(0, 18),
    topTracks,
  });
}
