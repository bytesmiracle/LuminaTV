'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Header } from '@/components/header';
import { MV_RESTORE_EVENT } from '@/components/global-mini-player';
import { EmptyState, LoadingState } from '@/components/states';
import { useToast } from '@/components/toast';
import { Icon } from '@/components/icon';
import type { MusicAlbum, MusicMvDetail, MusicMvItem } from '@/lib/types';
import { useMiniPlayerStore } from '@/lib/mini-player';
import {
  CURATED_RADIO_STATIONS,
  MUSIC_PLATFORM_LABELS,
  type MusicPlatform,
  type MusicTrack,
} from '@/lib/music-providers';
import { useMusicStore, type MusicQuality } from '@/lib/music-store';
import { cn, formatTime } from '@/lib/utils';

type ChartTab = 'hot' | 'new' | 'classic' | 'west' | 'jpkr' | 'artists' | 'mv' | 'radio' | 'favorites';

const MV_AREAS = ['全部', '内地', '港台', '欧美', '日本', '韩国'] as const;
type MvBrowseMode = 'all' | 'toplist' | 'first' | 'live' | 'exclusive';
const MV_MODES: Array<{ id: MvBrowseMode; label: string }> = [
  { id: 'all', label: '热门 MV' },
  { id: 'toplist', label: 'MV 排行' },
  { id: 'first', label: '最新上线' },
  { id: 'live', label: '现场 Live' },
  { id: 'exclusive', label: '官方出品' },
];

function formatPlayCount(n: number): string {
  if (!n || n <= 0) return '';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}

function formatMvDuration(ms: number): string {
  if (!ms || ms <= 0) return '';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const FEATURED_ARTISTS = [
  '周杰伦',
  '林俊杰',
  '陈奕迅',
  '邓紫棋',
  '孙燕姿',
  '五月天',
  '薛之谦',
  '毛不易',
  '王菲',
  '李荣浩',
  'Taylor Swift',
  'Coldplay',
  'YOASOBI',
  '米津玄师',
];

const CHART_META: Record<ChartTab, { label: string; desc: string; gradient: string }> = {
  hot: { label: '热歌榜', desc: '全网热门金曲实时更新 · 点击即播', gradient: 'from-amber-500/25 via-orange-500/10 to-transparent' },
  new: { label: '新歌榜', desc: '每日最新发布热门单曲抢先听', gradient: 'from-rose-500/25 via-pink-500/10 to-transparent' },
  classic: { label: '飙升榜', desc: '近期播放热度飙升最快单曲', gradient: 'from-indigo-500/25 via-violet-500/10 to-transparent' },
  west: { label: '欧美流行', desc: '欧美流行热单与高口碑单曲', gradient: 'from-sky-500/25 via-cyan-500/10 to-transparent' },
  jpkr: { label: '日韩精选', desc: 'J-Pop / K-Pop 人气热歌合集', gradient: 'from-fuchsia-500/25 via-purple-500/10 to-transparent' },
  artists: { label: '歌手 · 专辑', desc: '点击任意歌手查看 TA 的全部高清专辑与热门单曲', gradient: 'from-amber-500/25 via-rose-500/10 to-transparent' },
  mv: { label: '高清 MV', desc: '全网热门与最新官方高清 MV · 支持 1080P 蓝光在线观看与下载', gradient: 'from-violet-500/25 via-fuchsia-500/10 to-transparent' },
  radio: { label: '24/7 电台', desc: '国内高速直连电台 · 流行 / 老歌 / 粤语 / 轻音乐', gradient: 'from-emerald-500/25 via-teal-500/10 to-transparent' },
  favorites: { label: '我喜欢的音乐', desc: '保存在本机的个人红心收藏歌单', gradient: 'from-rose-500/25 via-amber-500/10 to-transparent' },
};

const DISCOVER_TABS: ChartTab[] = ['hot', 'new', 'classic', 'west', 'jpkr', 'artists', 'mv', 'radio'];

const SOURCE_FILTERS: Array<{ id: 'all' | Exclude<MusicPlatform, 'radio'>; label: string }> = [
  { id: 'all', label: '全平台' },
  { id: 'netease', label: '网易云' },
  { id: 'tencent', label: 'QQ音乐' },
  { id: 'kuwo', label: '酷我' },
  { id: 'kugou', label: '酷狗' },
];

const QUALITY_OPTIONS: Array<{ id: MusicQuality; label: string }> = [
  { id: '128', label: '128K' },
  { id: '320', label: '320K' },
  { id: '999', label: 'FLAC' },
];

const trackKey = (t: MusicTrack) => `${t.source}:${t.id}`;

function buildCoverProxy(track?: MusicTrack | null): string {
  if (!track || track.isRadio) return '';
  const sp = new URLSearchParams();
  if (track.coverUrl) sp.set('url', track.coverUrl);
  const q = `${track.name} ${track.artist}`.trim();
  if (q) sp.set('q', q);
  return `/api/music/pic?${sp.toString()}`;
}

function MusicCoverImg({
  src,
  alt,
  className,
  fallbackText = '♪',
}: {
  src: string;
  alt: string;
  className?: string;
  fallbackText?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (!src || failed) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-amber-500/20 via-orange-500/15 to-rose-500/20 text-accent/80 font-bold select-none">
        <span>{fallbackText}</span>
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export default function MusicPage() {
  const { toast } = useToast();
  const currentTrack = useMusicStore((s) => s.currentTrack);
  const playing = useMusicStore((s) => s.playing);
  const resolvedCover = useMusicStore((s) => s.resolvedCover);
  const lyrics = useMusicStore((s) => s.lyrics);
  const currentTime = useMusicStore((s) => s.currentTime);
  const duration = useMusicStore((s) => s.duration);
  const lyricsOpen = useMusicStore((s) => s.lyricsOpen);
  const quality = useMusicStore((s) => s.quality);
  const favorites = useMusicStore((s) => s.favorites);
  const customMusicApi = useMusicStore((s) => s.customMusicApi);
  const playTrack = useMusicStore((s) => s.playTrack);
  const toggleFavorite = useMusicStore((s) => s.toggleFavorite);
  const setQuality = useMusicStore((s) => s.setQuality);
  const setCustomMusicApi = useMusicStore((s) => s.setCustomMusicApi);
  const setLyricsOpen = useMusicStore((s) => s.setLyricsOpen);

  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | Exclude<MusicPlatform, 'radio'>>('all');
  const [activeTab, setActiveTab] = useState<ChartTab>('hot');
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [apiBoxOpen, setApiBoxOpen] = useState(false);
  const [apiDraft, setApiDraft] = useState(customMusicApi);
  /** 歌手主页 & 专辑详情浏览状态 */
  const [selectedArtist, setSelectedArtist] = useState<string>('');
  const [artistAlbums, setArtistAlbums] = useState<MusicAlbum[]>([]);
  const [selectedAlbum, setSelectedAlbum] = useState<MusicAlbum | null>(null);
  /** 高清 MV 状态 */
  const [mvMode, setMvMode] = useState<MvBrowseMode>('all');
  const [mvArea, setMvArea] = useState<(typeof MV_AREAS)[number]>('全部');
  const [mvItems, setMvItems] = useState<MusicMvItem[]>([]);
  const [mvOffset, setMvOffset] = useState(0);
  const [mvHasMore, setMvHasMore] = useState(false);
  const [mvLoadingMore, setMvLoadingMore] = useState(false);
  const [mvLoading, setMvLoading] = useState(false);
  const [activeMv, setActiveMv] = useState<MusicMvDetail | null>(null);
  const [mvDetailLoading, setMvDetailLoading] = useState(false);
  const [activeMvBr, setActiveMvBr] = useState<string>('1080');
  const mvVideoRef = useRef<HTMLVideoElement>(null);
  const mvInitialTimeRef = useRef<number>(0);
  const mvCurrentTimeRef = useRef<number>(0);
  const activeMvSnapshotRef = useRef<{ mv: MusicMvDetail | null; br: string }>({ mv: null, br: '1080' });

  useEffect(() => {
    activeMvSnapshotRef.current = { mv: activeMv, br: activeMvBr };
  }, [activeMv, activeMvBr]);

  useEffect(() => {
    setApiDraft(customMusicApi);
  }, [customMusicApi]);

  const openArtist = useCallback(
    async (rawArtist: string) => {
      const artistName = rawArtist.split(/[\/、,&]/)[0]?.trim() || rawArtist.trim();
      if (!artistName || artistName === '未知歌手' || artistName.includes('电台')) return;
      setActiveQuery('');
      setActiveTab('artists');
      setSelectedAlbum(null);
      setSelectedArtist(artistName);
      setLoading(true);
      try {
        const res = await fetch(`/api/music/catalog?type=artist&name=${encodeURIComponent(artistName)}`);
        if (!res.ok) throw new Error('拉取歌手专辑失败');
        const data = (await res.json()) as { albums?: MusicAlbum[]; topTracks?: MusicTrack[] };
        setArtistAlbums(data.albums ?? []);
        setTracks(data.topTracks ?? []);
      } catch (err) {
        toast(err instanceof Error ? err.message : '拉取歌手主页失败', 'error');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  const openAlbum = useCallback(
    async (album: MusicAlbum) => {
      setSelectedAlbum(album);
      setLoading(true);
      try {
        const res = await fetch(`/api/music/catalog?type=album&id=${encodeURIComponent(album.id)}`);
        if (!res.ok) throw new Error('拉取专辑曲目失败');
        const data = (await res.json()) as { album?: MusicAlbum; tracks?: MusicTrack[] };
        if (data.album) setSelectedAlbum(data.album);
        setTracks(data.tracks ?? []);
      } catch (err) {
        toast(err instanceof Error ? err.message : '拉取专辑详情失败', 'error');
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  const loadMvs = useCallback(
    async (opts: { mode?: MvBrowseMode | 'search'; area?: string; q?: string; offset?: number; append?: boolean }) => {
      const targetOffset = opts.offset ?? 0;
      const append = Boolean(opts.append);
      if (append) setMvLoadingMore(true);
      else setMvLoading(true);
      try {
        const sp = new URLSearchParams({
          mode: opts.mode || mvMode,
          area: opts.area || mvArea,
          limit: '36',
          offset: String(targetOffset),
        });
        if (opts.q) sp.set('q', opts.q);
        const res = await fetch(`/api/music/mv?${sp.toString()}`);
        if (!res.ok) throw new Error('MV 列表加载失败');
        const data = (await res.json()) as { list?: MusicMvItem[]; hasMore?: boolean };
        const incoming = data.list ?? [];
        setMvOffset(targetOffset + incoming.length);
        setMvHasMore(Boolean(data.hasMore) && incoming.length > 0);
        setMvItems((prev) => {
          if (!append) return incoming;
          const seen = new Set(prev.map((x) => x.id));
          const merged = [...prev];
          for (const it of incoming) {
            if (!seen.has(it.id)) {
              seen.add(it.id);
              merged.push(it);
            }
          }
          return merged;
        });
      } catch (err) {
        toast(err instanceof Error ? err.message : 'MV 加载失败', 'error');
        if (!append) setMvItems([]);
      } finally {
        setMvLoading(false);
        setMvLoadingMore(false);
      }
    },
    [mvMode, mvArea, toast]
  );

  const openMvPlayer = useCallback(
    async (item: MusicMvItem, opts?: { br?: string; startTime?: number; forceTheater?: boolean }) => {
      // 播放 MV 时自动暂停背景音乐，避免声音冲突
      if (useMusicStore.getState().playing) {
        useMusicStore.getState().setPlaying(false);
      }

      // 若当前 MV 悬浮小窗已打开，点选别的 MV 直接在悬浮小窗里无缝切换（不弹出大窗）
      const activeMiniVod = useMiniPlayerStore.getState().vod;
      if (!opts?.forceTheater && activeMiniVod?.mvId) {
        try {
          const res = await fetch(`/api/music/mv?id=${encodeURIComponent(item.id)}`);
          if (!res.ok) throw new Error('获取 MV 播放地址失败');
          const detail = (await res.json()) as MusicMvDetail;
          if (!detail.qualities || detail.qualities.length === 0) {
            throw new Error('该 MV 暂无可用清晰度');
          }
          const br =
            opts?.br && detail.qualities.some((q) => q.br === opts.br)
              ? opts.br
              : activeMiniVod.mvBr && detail.qualities.some((q) => q.br === activeMiniVod.mvBr)
                ? activeMiniVod.mvBr
                : detail.qualities[0].br;
          useMiniPlayerStore.getState().openMiniPlayer({
            mode: 'vod',
            badgeLabel: 'MV',
            mvId: detail.id,
            mvBr: br,
            watchHref: `/music?mv=${encodeURIComponent(detail.id)}&br=${encodeURIComponent(br)}`,
            url: `/api/music/mv?stream=1&id=${encodeURIComponent(detail.id)}&br=${encodeURIComponent(br)}`,
            title: `${detail.name} · ${detail.artist}`,
            episodeLabel: `${br}P`,
            currentTime: Math.max(0, opts?.startTime || 0),
            autoPlayOnSwitch: true,
          });
          toast(`已在悬浮小窗切换：${detail.name}`, 'success');
        } catch (err) {
          toast(err instanceof Error ? err.message : 'MV 切换失败', 'error');
        }
        return;
      }

      if (activeMiniVod?.mvId) {
        useMiniPlayerStore.getState().closeMiniPlayer('vod');
      }
      mvInitialTimeRef.current = Math.max(0, opts?.startTime || 0);
      setMvDetailLoading(true);
      setActiveMv({ ...item, qualities: [] });
      try {
        const res = await fetch(`/api/music/mv?id=${encodeURIComponent(item.id)}`);
        if (!res.ok) throw new Error('获取 MV 播放地址失败');
        const detail = (await res.json()) as MusicMvDetail;
        if (!detail.qualities || detail.qualities.length === 0) {
          throw new Error('该 MV 暂无可用清晰度');
        }
        setActiveMv(detail);
        const preferred = opts?.br && detail.qualities.some((q) => q.br === opts.br) ? opts.br : detail.qualities[0].br;
        setActiveMvBr(preferred);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'MV 播放失败', 'error');
        setActiveMv(null);
      } finally {
        setMvDetailLoading(false);
      }
    },
    [toast]
  );

  const minimizeMvToFloating = useCallback(() => {
    const snap = activeMvSnapshotRef.current;
    const mv = snap.mv;
    if (!mv) return;
    if (mv.qualities.length > 0) {
      const cur = mvVideoRef.current?.currentTime || 0;
      const br = snap.br || mv.qualities[0].br;
      useMiniPlayerStore.getState().openMiniPlayer({
        mode: 'vod',
        badgeLabel: 'MV',
        mvId: mv.id,
        mvBr: br,
        watchHref: `/music?mv=${encodeURIComponent(mv.id)}&br=${encodeURIComponent(br)}`,
        url: `/api/music/mv?stream=1&id=${encodeURIComponent(mv.id)}&br=${encodeURIComponent(br)}`,
        title: `${mv.name} · ${mv.artist}`,
        episodeLabel: `${br}P`,
        currentTime: cur,
      });
    }
    setActiveMv(null);
  }, []);

  // 离开 /music 页面时若 MV 弹窗仍开着，自动缩成悬浮小窗（与点播一致）
  useEffect(() => {
    return () => {
      const snap = activeMvSnapshotRef.current;
      const mv = snap.mv;
      if (mv && mv.qualities.length > 0) {
        const cur = mvCurrentTimeRef.current || 0;
        const br = snap.br || mv.qualities[0].br;
        useMiniPlayerStore.getState().openMiniPlayer({
          mode: 'vod',
          badgeLabel: 'MV',
          mvId: mv.id,
          mvBr: br,
          watchHref: `/music?mv=${encodeURIComponent(mv.id)}&br=${encodeURIComponent(br)}`,
          url: `/api/music/mv?stream=1&id=${encodeURIComponent(mv.id)}&br=${encodeURIComponent(br)}`,
          title: `${mv.name} · ${mv.artist}`,
          episodeLabel: `${br}P`,
          currentTime: cur,
        });
      }
    };
  }, []);

  // 从悬浮小窗点击「回到播放」还原 MV 影院大窗
  useEffect(() => {
    const onRestore = (evt: Event) => {
      const detail = (evt as CustomEvent<{ mvId?: string; br?: string; currentTime?: number }>).detail;
      if (!detail?.mvId) return;
      setActiveTab('mv');
      void openMvPlayer(
        { id: detail.mvId, name: 'MV', artist: '', coverUrl: '', playCount: 0, durationMs: 0 },
        { br: detail.br, startTime: detail.currentTime, forceTheater: true }
      );
    };
    window.addEventListener(MV_RESTORE_EVENT, onRestore);
    return () => window.removeEventListener(MV_RESTORE_EVENT, onRestore);
  }, [openMvPlayer]);

  // 支持从其他页面点悬浮小窗「回到播放」带着 ?mv=...&br=...&t=... 回来直接还原
  useEffect(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const mvId = sp.get('mv');
      if (mvId) {
        const br = sp.get('br') || undefined;
        const t = Number(sp.get('t')) || 0;
        setActiveTab('mv');
        void openMvPlayer(
          { id: mvId, name: 'MV', artist: '', coverUrl: '', playCount: 0, durationMs: 0 },
          { br, startTime: t, forceTheater: true }
        );
        window.history.replaceState(null, '', '/music');
      }
    } catch { /* 忽略 */ }
  }, [openMvPlayer]);

  useEffect(() => {
    if (!activeMv) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') minimizeMvToFloating();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeMv, minimizeMvToFloating]);

  const loadChart = useCallback(async (tab: ChartTab) => {
    if (tab === 'mv') {
      setSelectedArtist('');
      setSelectedAlbum(null);
      setArtistAlbums([]);
      void loadMvs({ mode: mvMode, area: mvArea });
      return;
    }
    if (tab === 'artists') {
      if (!selectedArtist) {
        void openArtist(FEATURED_ARTISTS[0]);
      }
      return;
    }
    setSelectedArtist('');
    setSelectedAlbum(null);
    setArtistAlbums([]);
    if (tab === 'favorites') {
      setTracks(useMusicStore.getState().favorites);
      return;
    }
    if (tab === 'radio') {
      setTracks(CURATED_RADIO_STATIONS);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/music/chart?type=${encodeURIComponent(tab)}`);
      if (!res.ok) throw new Error('榜单加载失败');
      const data = (await res.json()) as { list?: MusicTrack[] };
      setTracks(data.list ?? []);
    } catch {
      setTracks(CURATED_RADIO_STATIONS);
    } finally {
      setLoading(false);
    }
  }, [openArtist, selectedArtist, loadMvs, mvMode, mvArea]);

  const runSearch = useCallback(
    async (kw: string, src: 'all' | Exclude<MusicPlatform, 'radio'>) => {
      const q = kw.trim();
      if (!q) return;
      setActiveQuery(q);
      setSelectedArtist('');
      setSelectedAlbum(null);
      setArtistAlbums([]);
      if (activeTab === 'mv') {
        void loadMvs({ mode: 'search', q });
        return;
      }
      setLoading(true);
      try {
        const sp = new URLSearchParams({ q, source: src });
        const custom = useMusicStore.getState().customMusicApi;
        if (custom) sp.set('api', custom);
        const res = await fetch(`/api/music/search?${sp.toString()}`);
        if (!res.ok) throw new Error('音乐搜索失败');
        const data = (await res.json()) as { list?: MusicTrack[] };
        setTracks(data.list ?? []);
      } catch (err) {
        toast(err instanceof Error ? err.message : '音乐搜索失败', 'error');
      } finally {
        setLoading(false);
      }
    },
    [toast, activeTab, loadMvs]
  );

  useEffect(() => {
    if (!activeQuery) {
      void loadChart(activeTab);
    }
  }, [activeTab, activeQuery, loadChart]);

  useEffect(() => {
    if (!activeQuery && activeTab === 'favorites') {
      setTracks(favorites);
    }
  }, [favorites, activeTab, activeQuery]);

  const triggerDownload = (t: MusicTrack) => {
    if (t.isRadio) {
      toast('在线广播电台为实时流，暂不支持下载', 'info');
      return;
    }
    const sp = new URLSearchParams({
      id: t.id,
      source: t.source,
      br: quality,
      download: '1',
      filename: `${t.name} - ${t.artist}`,
    });
    if (t.playUrl) sp.set('playUrl', t.playUrl);
    if (customMusicApi) sp.set('api', customMusicApi);
    const a = document.createElement('a');
    a.href = `/api/music/url?${sp.toString()}`;
    a.download = `${t.name} - ${t.artist}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(`开始下载「${t.name}」`, 'success');
  };

  const heroMeta = CHART_META[activeTab];
  const heroTrack = tracks.find((t) => !t.isRadio) ?? tracks[0];
  const heroCover =
    activeTab === 'mv' && mvItems[0]?.coverUrl
      ? `/api/music/pic?url=${encodeURIComponent(mvItems[0].coverUrl)}`
      : selectedAlbum?.coverUrl
        ? `/api/music/pic?url=${encodeURIComponent(selectedAlbum.coverUrl)}`
        : artistAlbums[0]?.coverUrl
          ? `/api/music/pic?url=${encodeURIComponent(artistAlbums[0].coverUrl)}`
          : buildCoverProxy(heroTrack);
  const featuredTop =
    !activeQuery && activeTab !== 'radio' && activeTab !== 'artists' && activeTab !== 'mv'
      ? tracks.slice(0, 5)
      : [];

  return (
    <div className="min-h-screen flex flex-col bg-surface">
      <Header showSearch={false} />

      <div className="flex-1 flex min-h-0">
        {/* 左侧音乐平台导航栏（类似 Apple Music / 网易云桌面端） */}
        <aside className="hidden lg:flex w-[228px] shrink-0 flex-col border-r border-line/70 bg-surface-raised/40 px-3 py-5 justify-between sticky top-14 h-[calc(100vh-3.5rem)] overflow-y-auto scrollbar-thin">
          <div className="space-y-6">
            <div>
              <p className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-faint">
                发现音乐
              </p>
              <nav className="space-y-1">
                {DISCOVER_TABS.map((tab) => {
                  const active = !activeQuery && activeTab === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => {
                        setActiveQuery('');
                        setActiveTab(tab);
                      }}
                      className={cn(
                        'w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm transition-colors',
                        active
                          ? 'bg-accent text-on-accent font-semibold shadow-sm'
                          : 'text-muted hover:text-content hover:bg-hover'
                      )}
                    >
                      <span>{CHART_META[tab].label}</span>
                      {tab === 'mv' && (
                        <span className={cn('text-[10px] px-1.5 py-0.5 rounded', active ? 'bg-black/20' : 'bg-chip text-faint')}>
                          1080P
                        </span>
                      )}
                      {tab === 'radio' && (
                        <span className={cn('text-[10px] px-1.5 py-0.5 rounded', active ? 'bg-black/20' : 'bg-chip text-faint')}>
                          LIVE
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            <div>
              <p className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-faint">
                我的音乐库
              </p>
              <nav className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveQuery('');
                    setActiveTab('favorites');
                  }}
                  className={cn(
                    'w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm transition-colors',
                    !activeQuery && activeTab === 'favorites'
                      ? 'bg-accent text-on-accent font-semibold shadow-sm'
                      : 'text-muted hover:text-content hover:bg-hover'
                  )}
                >
                  <span>我喜欢的音乐</span>
                  {favorites.length > 0 && (
                    <span className="text-[11px] tabular-nums opacity-80">{favorites.length}</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setApiBoxOpen((v) => !v)}
                  className={cn(
                    'w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm transition-colors',
                    apiBoxOpen ? 'bg-chip text-content font-medium' : 'text-muted hover:text-content hover:bg-hover'
                  )}
                >
                  <span>音源设置</span>
                  <span className="text-[10px] text-faint">{customMusicApi ? '自定义' : '内置'}</span>
                </button>
              </nav>
            </div>
          </div>

          {/* 侧栏底部当前播放迷你卡片（含实时歌词与进度显示） */}
          {currentTrack && (
            <div className="mt-4 rounded-xl border border-line/70 bg-card p-2.5 space-y-2">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-lg bg-chip overflow-hidden shrink-0">
                  <MusicCoverImg
                    src={resolvedCover ? `/api/music/pic?url=${encodeURIComponent(resolvedCover)}&q=${encodeURIComponent(`${currentTrack.name} ${currentTrack.artist}`)}` : buildCoverProxy(currentTrack)}
                    alt={currentTrack.name}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-content truncate">{currentTrack.name}</p>
                  <p className="text-[11px] text-faint truncate">{currentTrack.artist}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setLyricsOpen(!lyricsOpen)}
                  className={cn(
                    'shrink-0 text-[11px] px-2 py-1 rounded-md transition-colors',
                    lyricsOpen ? 'bg-accent text-on-accent' : 'bg-accent/15 text-accent hover:bg-accent hover:text-white'
                  )}
                  title="展开/收起同步歌词"
                >
                  歌词
                </button>
              </div>
              {!currentTrack.isRadio && duration > 0 && (
                <div className="space-y-1">
                  <div className="h-1 w-full rounded-full bg-chip overflow-hidden">
                    <div
                      className="h-full bg-accent rounded-full transition-[width]"
                      style={{ width: `${Math.min(100, (currentTime / duration) * 100)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-faint tabular-nums">
                    <span className="truncate text-accent/85 max-w-[110px]">
                      {lyrics.findLast((l) => l.time <= currentTime + 0.25)?.text || '♪ 播放中'}
                    </span>
                    <span className="shrink-0">{formatTime(currentTime)} / {formatTime(duration)}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>

        {/* 右侧主舞台 */}
        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-5 pb-28 space-y-6">
          {/* 顶部搜索 + 平台筛选 + 音质选择 */}
          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
            <form
              className="flex-1 flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch(query, sourceFilter);
              }}
            >
              <div className="relative flex-1">
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    activeTab === 'mv'
                      ? '搜索 MV 歌名或歌手（如：邓紫棋、许嵩、林俊杰、Taylor Swift）...'
                      : '搜索歌曲、歌手、专辑（如：周杰伦、林俊杰、晴天）...'
                  }
                  className="input w-full h-10 pl-3.5 pr-16 rounded-xl"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setActiveQuery('');
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-faint hover:text-content px-1.5 py-0.5"
                  >
                    清空
                  </button>
                )}
              </div>
              <button type="submit" className="btn-primary h-10 px-5 rounded-xl shrink-0">
                搜索
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex rounded-xl bg-chip p-0.5 border border-line/60 text-xs">
                {SOURCE_FILTERS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setSourceFilter(s.id);
                      if (activeQuery) void runSearch(activeQuery, s.id);
                    }}
                    className={cn(
                      'px-2.5 py-1.5 rounded-lg transition-colors',
                      sourceFilter === s.id
                        ? 'bg-surface-raised text-content font-medium shadow-sm'
                        : 'text-muted hover:text-content'
                    )}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex rounded-xl bg-chip p-0.5 border border-line/60 text-xs">
                {QUALITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setQuality(opt.id)}
                    className={cn(
                      'px-2 py-1.5 rounded-lg transition-colors',
                      quality === opt.id
                        ? 'bg-accent text-on-accent font-medium shadow-sm'
                        : 'text-muted hover:text-content'
                    )}
                    title="优先音质"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 移动端横向频道切换 */}
          <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
            {([...DISCOVER_TABS, 'favorites'] as ChartTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  setActiveQuery('');
                  setActiveTab(tab);
                }}
                className={cn(
                  'shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                  !activeQuery && activeTab === tab
                    ? 'bg-accent text-on-accent'
                    : 'bg-chip text-muted hover:text-content'
                )}
              >
                {CHART_META[tab].label}
              </button>
            ))}
          </div>

          {apiBoxOpen && (
            <div className="rounded-xl border border-line/60 bg-card p-3 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 text-xs">
              <span className="text-muted shrink-0">自定义 Meting 音源地址：</span>
              <input
                type="url"
                value={apiDraft}
                onChange={(e) => setApiDraft(e.target.value)}
                placeholder="留空使用内置多节点 Meting 聚合接口"
                className="input h-8 flex-1 text-xs"
              />
              <button
                type="button"
                className="btn-primary btn-sm shrink-0"
                onClick={() => {
                  setCustomMusicApi(apiDraft);
                  setApiBoxOpen(false);
                  toast(apiDraft.trim() ? '已保存自定义音乐源' : '已恢复内置多节点音乐源', 'success');
                }}
              >
                保存
              </button>
            </div>
          )}

          {/* 歌单/榜单 Hero 头部（类似 Apple Music / Spotify 歌单头图） */}
          <section
            className={cn(
              'relative rounded-2xl border border-line/70 bg-gradient-to-r p-5 sm:p-6 overflow-hidden',
              activeQuery ? 'from-accent/20 via-surface-raised to-surface-raised' : heroMeta.gradient
            )}
          >
            <div className="flex flex-col sm:flex-row sm:items-center gap-5">
              <div className="w-24 h-24 sm:w-32 sm:h-32 rounded-2xl bg-surface-raised border border-white/10 shadow-xl overflow-hidden shrink-0">
                <MusicCoverImg src={heroCover} alt={heroMeta.label} className="w-full h-full object-cover" />
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-surface/70 text-accent border border-accent/25">
                  {selectedAlbum
                    ? `专辑 · ${selectedAlbum.releaseYear || '精选'}`
                    : selectedArtist
                      ? '歌手主页 · 全部专辑'
                      : activeQuery
                        ? '全网聚合搜索'
                        : '光影音乐馆'}
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold text-content truncate">
                  {selectedAlbum
                    ? selectedAlbum.name
                    : selectedArtist
                      ? selectedArtist
                      : activeQuery
                        ? `“${activeQuery}”`
                        : heroMeta.label}
                </h1>
                <p className="text-xs sm:text-sm text-muted">
                  {activeTab === 'mv'
                    ? activeQuery
                      ? `共搜索到 ${mvItems.length} 部高清 MV · 点击任意卡片即可 1080P 蓝光观看或下载`
                      : `${heroMeta.desc} · 共 ${mvItems.length} 部`
                    : selectedAlbum
                      ? `${selectedAlbum.artist}${selectedAlbum.genre ? ` · ${selectedAlbum.genre}` : ''} · 共 ${tracks.length} 首`
                      : selectedArtist
                        ? `已聚合 ${artistAlbums.length} 张高清专辑 · ${tracks.length} 首热门单曲`
                        : activeQuery
                          ? `共聚合 ${tracks.length} 首曲目 · 点击歌手名可查看 TA 的全部专辑`
                          : `${heroMeta.desc} · 共 ${tracks.length} 首`}
                </p>

                <div className="pt-1 flex flex-wrap items-center gap-2">
                  {activeTab === 'mv' ? (
                    <button
                      type="button"
                      disabled={mvItems.length === 0}
                      onClick={() => {
                        if (mvItems[0]) void openMvPlayer(mvItems[0]);
                      }}
                      className="btn-primary whitespace-nowrap shrink-0 rounded-full px-5 py-2 text-xs font-semibold shadow-md disabled:opacity-40"
                    >
                      ▶ 播放首支 MV
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={tracks.length === 0}
                      onClick={() => {
                        const playable = tracks.filter((t) => !t.isRadio);
                        const list = playable.length > 0 ? playable : tracks;
                        if (list[0]) playTrack(list[0], list);
                      }}
                      className="btn-primary whitespace-nowrap shrink-0 rounded-full px-5 py-2 text-xs font-semibold shadow-md disabled:opacity-40"
                    >
                      {selectedAlbum ? '▶ 播放整张专辑' : '▶ 播放全部'}
                    </button>
                  )}
                  {selectedAlbum && selectedArtist && (
                    <button
                      type="button"
                      onClick={() => void openArtist(selectedArtist)}
                      className="btn-ghost whitespace-nowrap shrink-0 rounded-full px-4 py-2 text-xs border border-line"
                    >
                      ← 返回 {selectedArtist} 的专辑
                    </button>
                  )}
                  {activeQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setActiveQuery('');
                      }}
                      className="btn-ghost whitespace-nowrap shrink-0 rounded-full px-4 py-2 text-xs border border-line"
                    >
                      清空搜索 · 返回榜单
                    </button>
                  )}
                </div>
              </div>

              {/* 仅在宽屏桌面端（>=1280px）预留音乐播放器默认停靠槽位，平板与小屏保持宽敞排版 */}
              <div
                data-music-hero-dock
                aria-hidden="true"
                className="hidden xl:block shrink-0 w-[460px] 2xl:w-[500px] h-[106px]"
              />
            </div>
          </section>

          {/* 歌手快捷切换胶囊 + 歌手专辑封面墙 */}
          {!activeQuery && activeTab === 'artists' && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-faint mr-1">热门歌手：</span>
                {FEATURED_ARTISTS.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => void openArtist(name)}
                    className={cn(
                      'px-3 py-1 rounded-full text-xs font-medium transition-colors',
                      selectedArtist === name
                        ? 'bg-accent text-on-accent shadow-sm'
                        : 'bg-chip text-muted hover:text-content hover:bg-hover'
                    )}
                  >
                    {name}
                  </button>
                ))}
              </div>

              {!selectedAlbum && artistAlbums.length > 0 && (
                <div>
                  <h2 className="text-sm font-semibold text-content mb-3">
                    {selectedArtist} 的专辑（{artistAlbums.length}）
                  </h2>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
                    {artistAlbums.map((al) => (
                      <button
                        key={al.id}
                        type="button"
                        onClick={() => void openAlbum(al)}
                        className="group text-left rounded-xl border border-line/60 bg-card p-2.5 hover:border-accent/60 hover:bg-hover/50 transition-all"
                      >
                        <div className="relative aspect-square rounded-lg overflow-hidden bg-chip mb-2">
                          <MusicCoverImg
                            src={`/api/music/pic?url=${encodeURIComponent(al.coverUrl)}`}
                            alt={al.name}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        </div>
                        <p className="text-xs font-semibold text-content truncate group-hover:text-accent">
                          {al.name}
                        </p>
                        <p className="text-[11px] text-faint truncate mt-0.5">
                          {al.releaseYear || '专辑'}
                          {al.trackCount > 0 ? ` · ${al.trackCount}首` : ''}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 精选视觉封面卡片（Top 5 视觉橱窗） */}
          {!loading && featuredTop.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold text-content mb-3">精选推荐</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3.5">
                {featuredTop.map((t) => {
                  const key = trackKey(t);
                  const isCurrent = currentTrack && trackKey(currentTrack) === key;
                  return (
                    <div
                      key={key}
                      onClick={() => playTrack(t, tracks)}
                      className={cn(
                        'group rounded-xl border bg-card p-2.5 cursor-pointer transition-all hover:border-accent/50 hover:bg-hover/50',
                        isCurrent ? 'border-accent/70 bg-accent/10' : 'border-line/60'
                      )}
                    >
                      <div className="relative aspect-square rounded-lg overflow-hidden bg-chip mb-2.5">
                        <MusicCoverImg
                          src={buildCoverProxy(t)}
                          alt={t.name}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-end justify-end p-2">
                          <span className="w-9 h-9 rounded-full bg-accent text-on-accent flex items-center justify-center text-xs font-bold shadow-lg opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all">
                            {isCurrent && playing ? '❚❚' : '▶'}
                          </span>
                        </div>
                      </div>
                      <p className={cn('text-xs font-semibold truncate', isCurrent ? 'text-accent' : 'text-content')}>
                        {t.name}
                      </p>
                      <p className="text-[11px] text-faint truncate mt-0.5">{t.artist}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 高清 MV 频道视图 */}
          {activeTab === 'mv' ? (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap rounded-xl bg-chip p-0.5 border border-line/60 text-xs">
                  {MV_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setActiveQuery('');
                        setMvOffset(0);
                        setMvMode(m.id);
                      }}
                      className={cn(
                        'px-3 py-1.5 rounded-lg transition-colors',
                        !activeQuery && mvMode === m.id
                          ? 'bg-accent text-on-accent font-medium shadow-sm'
                          : 'text-muted hover:text-content'
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {mvMode !== 'exclusive' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {MV_AREAS.map((area) => (
                      <button
                        key={area}
                        type="button"
                        onClick={() => {
                          setActiveQuery('');
                          setMvOffset(0);
                          setMvArea(area);
                        }}
                        className={cn(
                          'px-3 py-1 rounded-full text-xs font-medium transition-colors',
                          !activeQuery && mvArea === area
                            ? 'bg-accent text-on-accent shadow-sm'
                            : 'bg-chip text-muted hover:text-content hover:bg-hover'
                        )}
                      >
                        {area}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {mvLoading ? (
                <LoadingState label="正在加载高清 MV..." />
              ) : mvItems.length === 0 ? (
                <EmptyState
                  variant="plain"
                  title="暂无匹配的 MV"
                  description="试试切换地区标签或搜索其他歌手/歌名"
                />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
                  {mvItems.map((mv) => (
                    <div
                      key={mv.id}
                      onClick={() => void openMvPlayer(mv)}
                      className="group rounded-xl border border-line/60 bg-card overflow-hidden cursor-pointer hover:border-accent/60 hover:bg-hover/40 transition-all"
                    >
                      <div className="relative aspect-video bg-chip overflow-hidden">
                        <MusicCoverImg
                          src={mv.coverUrl ? `/api/music/pic?url=${encodeURIComponent(mv.coverUrl)}` : ''}
                          alt={mv.name}
                          fallbackText="MV"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/20 opacity-90" />
                        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                          <span className="w-12 h-12 rounded-full bg-accent/90 text-on-accent flex items-center justify-center text-base font-bold shadow-xl backdrop-blur">
                            ▶
                          </span>
                        </div>
                        {mv.playCount > 0 && (
                          <span className="absolute top-2 right-2 text-[10px] px-2 py-0.5 rounded-full bg-black/55 text-white/90 backdrop-blur tabular-nums">
                            ▶ {formatPlayCount(mv.playCount)}
                          </span>
                        )}
                        {mv.durationMs > 0 && (
                          <span className="absolute bottom-2 right-2 text-[10px] px-1.5 py-0.5 rounded bg-black/65 text-white/90 tabular-nums">
                            {formatMvDuration(mv.durationMs)}
                          </span>
                        )}
                        <span className="absolute bottom-2 left-2 text-[10px] px-1.5 py-0.5 rounded bg-accent/85 text-on-accent font-medium">
                          MV
                        </span>
                      </div>
                      <div className="p-3">
                        <p className="text-sm font-semibold text-content truncate group-hover:text-accent">
                          {mv.name}
                        </p>
                        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-faint">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openArtist(mv.artist);
                            }}
                            className="hover:text-accent hover:underline truncate"
                            title={`查看 ${mv.artist} 的专辑`}
                          >
                            {mv.artist}
                          </button>
                          {mv.briefDesc && <span className="truncate text-[11px] opacity-75">{mv.briefDesc}</span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!mvLoading && mvHasMore && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={mvLoadingMore}
                    onClick={() =>
                      void loadMvs({
                        mode: activeQuery ? 'search' : mvMode,
                        area: mvArea,
                        q: activeQuery || undefined,
                        offset: mvOffset,
                        append: true,
                      })
                    }
                    className="btn-ghost rounded-full px-6 py-2 text-xs border border-line hover:border-accent/60 disabled:opacity-50"
                  >
                    {mvLoadingMore ? '正在加载更多 MV...' : `加载更多 MV（已加载 ${mvItems.length} 部）`}
                  </button>
                </div>
              )}
            </section>
          ) : (
            /* 完整曲目表 */
            <section>
            <div className="flex items-center justify-between mb-2.5">
              <h2 className="text-sm font-semibold text-content">
                {activeQuery ? '搜索结果' : '全部曲目'}
              </h2>
              <span className="text-xs text-faint tabular-nums">{tracks.length} 首</span>
            </div>

            {loading ? (
              <LoadingState label="正在聚合音乐曲库..." />
            ) : tracks.length === 0 ? (
              <EmptyState
                variant="plain"
                title={activeTab === 'favorites' && !activeQuery ? '还没有收藏任何歌曲' : '未找到匹配的歌曲'}
                description="试试换个关键词，或切换上方音乐平台标签"
              />
            ) : (
              <div className="rounded-2xl border border-line/70 bg-surface-raised/50 overflow-hidden divide-y divide-line/40">
                {tracks.map((t, idx) => {
                  const key = trackKey(t);
                  const isCurrent = currentTrack && trackKey(currentTrack) === key;
                  const isFav = favorites.some((f) => trackKey(f) === key);
                  return (
                    <div
                      key={key}
                      onClick={() => playTrack(t, tracks)}
                      className={cn(
                        'group flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors',
                        isCurrent ? 'bg-accent/10' : 'hover:bg-hover/60'
                      )}
                    >
                      <div className="w-6 text-center shrink-0 text-xs tabular-nums">
                        {isCurrent ? (
                          <span className="text-accent font-bold">{playing ? '▶' : '❚❚'}</span>
                        ) : (
                          <span className="text-faint group-hover:text-accent">{idx + 1}</span>
                        )}
                      </div>

                      <div className="w-10 h-10 rounded-lg bg-chip overflow-hidden shrink-0 border border-line/40">
                        <MusicCoverImg src={buildCoverProxy(t)} alt={t.name} className="w-full h-full object-cover" />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={cn(
                              'text-sm font-medium truncate',
                              isCurrent ? 'text-accent' : 'text-content group-hover:text-accent'
                            )}
                          >
                            {t.name}
                          </span>
                          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-chip text-faint">
                            {MUSIC_PLATFORM_LABELS[t.source]}
                          </span>
                        </div>
                        <div className="text-xs text-faint truncate mt-0.5 flex items-center gap-1">
                          {!t.isRadio ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openArtist(t.artist);
                              }}
                              className="hover:text-accent hover:underline truncate"
                              title={`查看 ${t.artist} 的专辑与热门单曲`}
                            >
                              {t.artist}
                            </button>
                          ) : (
                            <span className="truncate">{t.artist}</span>
                          )}
                          {t.album && <span className="truncate">· {t.album}</span>}
                        </div>
                      </div>

                      <div
                        className="shrink-0 flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => toggleFavorite(t)}
                          aria-label={isFav ? '取消收藏' : '收藏歌曲'}
                          title={isFav ? '取消收藏' : '收藏'}
                          className={cn(
                            'p-1.5 rounded-lg transition-colors',
                            isFav ? 'text-rose-400 bg-rose-500/10' : 'text-faint hover:text-rose-400 hover:bg-hover'
                          )}
                        >
                          <svg
                            className="w-4 h-4"
                            fill={isFav ? 'currentColor' : 'none'}
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={1.8}
                              d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"
                            />
                          </svg>
                        </button>

                        {!t.isRadio && (
                          <button
                            type="button"
                            onClick={() => triggerDownload(t)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs bg-chip text-muted hover:bg-accent hover:text-white transition-colors"
                            title={`下载 ${t.name}`}
                          >
                            <Icon name="download" className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">下载</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          )}
        </main>
      </div>

      {/* 居中高清 MV 影院弹窗（点击背景遮罩或按 Esc 自动缩成悬浮小窗） */}
      {activeMv && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-6"
          onClick={minimizeMvToFloating}
        >
          <div
            className="w-full max-w-4xl rounded-2xl border border-white/10 bg-surface-raised shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 顶部信息与清晰度/下载操作栏 */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-line/70">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm sm:text-base font-bold text-content truncate">{activeMv.name}</h3>
                <p className="text-xs text-faint truncate mt-0.5">
                  {activeMv.artist}
                  {activeMv.publishTime ? ` · ${activeMv.publishTime}` : ''}
                  {activeMv.playCount > 0 ? ` · ${formatPlayCount(activeMv.playCount)} 次播放` : ''}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {activeMv.qualities.length > 0 && (
                  <div className="inline-flex rounded-lg bg-chip p-0.5 border border-line/60 text-xs">
                    {activeMv.qualities.map((q) => (
                      <button
                        key={q.br}
                        type="button"
                        onClick={() => {
                          mvInitialTimeRef.current = mvVideoRef.current?.currentTime || 0;
                          setActiveMvBr(q.br);
                        }}
                        className={cn(
                          'px-2 py-1 rounded-md transition-colors',
                          activeMvBr === q.br
                            ? 'bg-accent text-on-accent font-semibold'
                            : 'text-muted hover:text-content'
                        )}
                      >
                        {q.br}P
                      </button>
                    ))}
                  </div>
                )}

                {activeMv.qualities.length > 0 && (
                  <button
                    type="button"
                    onClick={minimizeMvToFloating}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs bg-chip text-muted hover:bg-hover hover:text-content transition-colors"
                    title="缩小为可拖拽悬浮小窗"
                  >
                    悬浮小窗
                  </button>
                )}

                {activeMv.qualities.length > 0 && (
                  <a
                    href={`/api/music/mv?stream=1&id=${encodeURIComponent(activeMv.id)}&br=${encodeURIComponent(activeMvBr)}&download=1&title=${encodeURIComponent(`${activeMv.name} - ${activeMv.artist}`)}`}
                    download={`${activeMv.name} - ${activeMv.artist}.mp4`}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs bg-chip text-muted hover:bg-accent hover:text-white transition-colors"
                    title="下载 MP4 视频"
                  >
                    <Icon name="download" className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">下载 MP4</span>
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => setActiveMv(null)}
                  className="w-8 h-8 rounded-lg bg-chip text-muted hover:text-content hover:bg-hover flex items-center justify-center text-sm"
                  aria-label="停止并关闭 MV 弹窗"
                  title="停止并关闭"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* 16:9 播放器舞台 */}
            <div className="relative aspect-video bg-black flex items-center justify-center">
              {mvDetailLoading || activeMv.qualities.length === 0 ? (
                <LoadingState label="正在解析高清 MV 视频流..." />
              ) : (
                <video
                  ref={mvVideoRef}
                  key={`${activeMv.id}-${activeMvBr}`}
                  src={`/api/music/mv?stream=1&id=${encodeURIComponent(activeMv.id)}&br=${encodeURIComponent(activeMvBr)}`}
                  poster={activeMv.coverUrl ? `/api/music/pic?url=${encodeURIComponent(activeMv.coverUrl)}` : undefined}
                  controls
                  autoPlay
                  playsInline
                  onTimeUpdate={(e) => {
                    mvCurrentTimeRef.current = e.currentTarget.currentTime || 0;
                  }}
                  onLoadedMetadata={(e) => {
                    const target = mvInitialTimeRef.current;
                    if (target > 1 && Number.isFinite(e.currentTarget.duration) && target < e.currentTarget.duration - 1) {
                      e.currentTarget.currentTime = target;
                    }
                    mvInitialTimeRef.current = 0;
                  }}
                  className="w-full h-full object-contain"
                />
              )}
            </div>

            {activeMv.desc && (
              <div className="px-4 py-2.5 text-xs text-muted border-t border-line/50 line-clamp-2">
                {activeMv.desc}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
