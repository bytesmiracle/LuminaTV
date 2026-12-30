import { NextResponse } from 'next/server';
import { getCache, setCache } from '@/lib/fetch-utils';
import { isTrialFee } from '@/lib/music-filter';
import type { MusicTrack } from '@/lib/music-providers';
import type { MusicAlbum } from '@/lib/types';

export type { MusicAlbum };
export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NETEASE_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://music.163.com/',
  Accept: 'application/json',
};

function upgradeCover(url: string | undefined, size = 600): string {
  if (!url || typeof url !== 'string') return '';
  const clean = url.trim().replace(/^http:\/\//i, 'https://');
  if (!clean) return '';
  if (/music\.126\.net/i.test(clean) && !clean.includes('param=')) {
    return `${clean}?param=${size}y${size}`;
  }
  return clean;
}

async function fetchJson<T>(url: string, headers: Record<string, string>, timeoutMs = 7000): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface NeteaseArtistSummary {
  id?: number;
  name?: string;
  picUrl?: string;
  img1v1Url?: string;
}

interface NeteaseAlbumRaw {
  id?: number;
  name?: string;
  picUrl?: string;
  publishTime?: number;
  size?: number;
  type?: string;
  artist?: { name?: string };
  artists?: Array<{ name?: string }>;
}

interface NeteaseSongRaw {
  id?: number;
  name?: string;
  fee?: number;
  ar?: Array<{ name?: string }>;
  artists?: Array<{ name?: string }>;
  al?: { name?: string; picUrl?: string };
  album?: { name?: string; picUrl?: string };
}

function mapNeteaseSong(s: NeteaseSongRaw, fallbackArtist: string, fallbackAlbum = '', fallbackCover = ''): MusicTrack {
  const singers = s.ar || s.artists || [];
  const artist = singers.map((x) => x?.name).filter(Boolean).join('/') || fallbackArtist;
  const albumName = String(s.al?.name || s.album?.name || fallbackAlbum || '').trim();
  const coverUrl = upgradeCover(s.al?.picUrl || s.album?.picUrl || fallbackCover, 400);
  return {
    id: String(s.id || ''),
    name: String(s.name || '').trim(),
    artist,
    album: albumName,
    source: 'netease',
    coverUrl: coverUrl || undefined,
    isVip: isTrialFee(s.fee),
  };
}

function formatYear(publishTime?: number): string {
  if (!publishTime || !Number.isFinite(publishTime) || publishTime <= 0) return '';
  const y = new Date(publishTime).getFullYear();
  return y >= 1950 && y <= 2100 ? String(y) : '';
}

async function fetchNeteaseArtistCatalog(name: string): Promise<{
  artist: string;
  coverUrl: string;
  albums: MusicAlbum[];
  topTracks: MusicTrack[];
} | null> {
  const search = await fetchJson<{
    result?: { artists?: NeteaseArtistSummary[] };
  }>(
    `https://music.163.com/api/search/get/web?s=${encodeURIComponent(name)}&type=100&limit=6`,
    NETEASE_HEADERS,
    6000
  );
  const artists = search?.result?.artists ?? [];
  if (artists.length === 0) return null;

  const lower = name.toLowerCase();
  const matched =
    artists.find((a) => String(a.name || '').trim().toLowerCase() === lower) ??
    artists[0];
  if (!matched?.id) return null;

  const [albumsRes, hotRes] = await Promise.all([
    fetchJson<{ hotAlbums?: NeteaseAlbumRaw[] }>(
      `https://music.163.com/api/artist/albums/${matched.id}?limit=24`,
      NETEASE_HEADERS,
      6500
    ),
    fetchJson<{ artist?: NeteaseArtistSummary; hotSongs?: NeteaseSongRaw[] }>(
      `https://music.163.com/api/v1/artist/${matched.id}`,
      NETEASE_HEADERS,
      6500
    ),
  ]);

  const artistName = String(hotRes?.artist?.name || matched.name || name).trim();
  const seen = new Set<string>();
  const albums: MusicAlbum[] = [];
  for (const a of albumsRes?.hotAlbums ?? []) {
    if (!a?.id || !a.name) continue;
    const key = String(a.name).trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    albums.push({
      id: String(a.id),
      name: String(a.name).trim(),
      artist: String(a.artist?.name || a.artists?.[0]?.name || artistName).trim(),
      coverUrl: upgradeCover(a.picUrl, 600),
      releaseYear: formatYear(a.publishTime),
      genre: typeof a.type === 'string' && a.type.trim() ? a.type.trim() : undefined,
      trackCount: Number(a.size || 0),
    });
  }

  const topTracks: MusicTrack[] = (hotRes?.hotSongs ?? [])
    .filter((s) => s && s.id && s.name)
    .slice(0, 25)
    .map((s) => mapNeteaseSong(s, artistName));

  const coverUrl =
    upgradeCover(hotRes?.artist?.picUrl || matched.picUrl || matched.img1v1Url, 600) ||
    albums[0]?.coverUrl ||
    topTracks[0]?.coverUrl ||
    '';

  if (albums.length === 0 && topTracks.length === 0) return null;
  return {
    artist: artistName,
    coverUrl,
    albums: albums.slice(0, 20),
    topTracks,
  };
}

async function fetchNeteaseAlbumDetail(id: string): Promise<{ album: MusicAlbum; tracks: MusicTrack[] } | null> {
  if (!/^\d+$/.test(id)) return null;
  const data = await fetchJson<{
    code?: number;
    album?: NeteaseAlbumRaw;
    songs?: NeteaseSongRaw[];
  }>(`https://music.163.com/api/v1/album/${encodeURIComponent(id)}`, NETEASE_HEADERS, 7000);
  if (!data?.album) return null;

  const raw = data.album;
  const coverUrl = upgradeCover(raw.picUrl, 600);
  const artist = String(raw.artist?.name || raw.artists?.[0]?.name || '未知歌手').trim();
  const album: MusicAlbum = {
    id: String(raw.id || id),
    name: String(raw.name || '未知专辑').trim(),
    artist,
    coverUrl,
    releaseYear: formatYear(raw.publishTime),
    genre: typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : undefined,
    trackCount: Number(raw.size || data.songs?.length || 0),
  };

  const tracks: MusicTrack[] = (data.songs ?? [])
    .filter((s) => s && s.id && s.name)
    .map((s) => mapNeteaseSong(s, artist, album.name, coverUrl));

  return { album, tracks };
}

async function fetchItunesArtistFallback(name: string): Promise<{
  artist: string;
  coverUrl: string;
  albums: MusicAlbum[];
  topTracks: MusicTrack[];
}> {
  const albumData = await fetchJson<{ results?: Array<Record<string, unknown>> }>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&media=music&entity=album&limit=24`,
    { 'User-Agent': UA, Accept: 'application/json' },
    6500
  );
  const rawAlbums = Array.isArray(albumData?.results) ? albumData.results : [];
  const seen = new Set<string>();
  const albums: MusicAlbum[] = [];
  for (const r of rawAlbums) {
    if (!r.collectionId || !r.collectionName) continue;
    const key = String(r.collectionName).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    albums.push({
      id: `itunes:${String(r.collectionId)}`,
      name: String(r.collectionName),
      artist: String(r.artistName || name),
      coverUrl: String(r.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      releaseYear: String(r.releaseDate || '').slice(0, 4),
      genre: typeof r.primaryGenreName === 'string' ? r.primaryGenreName : undefined,
      trackCount: Number(r.trackCount || 0),
    });
  }
  return {
    artist: name,
    coverUrl: albums[0]?.coverUrl || '',
    albums: albums.slice(0, 18),
    topTracks: [],
  };
}

async function fetchItunesAlbumDetail(rawId: string): Promise<{ album: MusicAlbum; tracks: MusicTrack[] } | null> {
  const cleanId = rawId.replace(/^itunes:/, '');
  if (!/^\d+$/.test(cleanId)) return null;
  const data = await fetchJson<{ results?: Array<Record<string, unknown>> }>(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(cleanId)}&entity=song`,
    { 'User-Agent': UA, Accept: 'application/json' },
    7000
  );
  const rows = Array.isArray(data?.results) ? data.results : [];
  const col = rows.find((r) => r.wrapperType === 'collection');
  if (!col) return null;

  const album: MusicAlbum = {
    id: rawId,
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
      source: 'tencent',
      coverUrl: String(r.artworkUrl100 || col.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    }));

  return { album, tracks };
}

/**
 * 歌手主页 & 专辑详情接口（网易云官方主源 + iTunes 全球兜底）：
 * - ?type=artist&name=周杰伦  -> 返回该歌手的所有高清专辑 + 热门单曲
 * - ?type=album&id=123456    -> 返回该专辑 600x600 封面元数据 + 完整曲目表
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const type = (sp.get('type') || 'artist').trim();

  if (type === 'album') {
    const id = (sp.get('id') || '').trim();
    if (!id) return NextResponse.json({ error: '缺少专辑 ID' }, { status: 400 });

    const cacheKey = `music-catalog-album-v2:${id}`;
    const cached = getCache<{ album: MusicAlbum; tracks: MusicTrack[] }>(cacheKey);
    if (cached) return NextResponse.json(cached);

    const detail = id.startsWith('itunes:')
      ? await fetchItunesAlbumDetail(id)
      : (await fetchNeteaseAlbumDetail(id)) ?? (await fetchItunesAlbumDetail(id));

    if (!detail) return NextResponse.json({ error: '未找到该专辑信息' }, { status: 404 });
    setCache(cacheKey, detail, 30 * 60 * 1000);
    return NextResponse.json(detail);
  }

  // type === 'artist'
  const name = (sp.get('name') || '').trim().slice(0, 60);
  if (!name) return NextResponse.json({ albums: [], topTracks: [] });

  const cacheKey = `music-catalog-artist-v2:${name.toLowerCase()}`;
  const cached = getCache<{ artist: string; coverUrl: string; albums: MusicAlbum[]; topTracks: MusicTrack[] }>(cacheKey);
  if (cached) return NextResponse.json(cached);

  const result = (await fetchNeteaseArtistCatalog(name)) ?? (await fetchItunesArtistFallback(name));
  if (result.albums.length > 0 || result.topTracks.length > 0) {
    setCache(cacheKey, result, 30 * 60 * 1000);
  }
  return NextResponse.json(result);
}
