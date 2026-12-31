'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header } from '@/components/header';
import { MV_RESTORE_EVENT } from '@/lib/mini-player';
import { EmptyState, LoadingState } from '@/components/states';
import { useToast } from '@/components/toast';
import { Icon } from '@/components/icon';
import { MusicSpectrum, useSpectrumStyle } from '@/components/music-spectrum';
import { useBodyScrollLock, useFocusTrap } from '@/components/use-focus-trap';
import type { MusicAlbum, MusicMvDetail, MusicMvItem } from '@/lib/types';
import { inspectLxScript, resolveTrackWithLxScript, testLxScript } from '@/lib/lx-runner';
import { useMiniPlayerStore } from '@/lib/mini-player';
import { isDesktopApp, isStandalonePopup, MUSIC_SYNC_CHANNEL, tryOpenDesktopVodWindow } from '@/lib/desktop-window';
import {
  buildMusicChartCacheKey,
  buildMusicMvCacheKey,
  getSmartCache,
  setSmartCache,
} from '@/lib/smart-cache';
import {
  CURATED_RADIO_STATIONS,
  LX_SOURCE_LABELS,
  MUSIC_PLATFORM_LABELS,
  parseLxScriptMeta,
  type LxSourceScript,
  type MusicPlatform,
  type MusicTrack,
} from '@/lib/music-providers';
import { useMusicStore, type MusicQuality } from '@/lib/music-store';
import { DEFAULT_PODCAST_FEEDS, type PodcastFeedItem } from '@/lib/podcast';
import {
  BGM_CATEGORIES,
  SFX_CATEGORIES,
  type MaterialAudioItem,
  type MaterialKind,
} from '@/lib/royalty-free-audio';
import { useTvMode } from '@/components/tv-shell';
import { cn, formatTime } from '@/lib/utils';

type ChartTab =
  | 'hot'
  | 'soar'
  | 'new'
  | 'douyin'
  | 'rap'
  | 'electronic'
  | 'dance'
  | 'guofeng'
  | 'chinese'
  | 'cantonese'
  | 'west'
  | 'jp'
  | 'kr'
  | 'artists'
  | 'mv'
  | 'podcast'
  | 'radio'
  | 'materials'
  | 'favorites';

/** 音乐榜单子分类（统一 3 字） */
const RANK_SUB_TABS: ChartTab[] = ['hot', 'soar', 'new', 'douyin', 'rap', 'electronic', 'dance', 'guofeng'];

/** 地区语种子分类（统一 4 字） */
const REGION_SUB_TABS: ChartTab[] = ['chinese', 'cantonese', 'west', 'jp', 'kr'];

type SidebarGroupId = 'ranks' | 'regions' | 'artists' | 'mv' | 'podcast' | 'radio' | 'materials';

const IS_ANDROID_EXPORT = process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1';

/** 左侧「发现音乐」一级菜单（统一 4 字对齐；安卓离线模式隐藏未实现的播客与商用素材接口入口） */
const SIDEBAR_DISCOVER_ITEMS: Array<{ id: SidebarGroupId; label: string; defaultTab: ChartTab }> = [
  { id: 'ranks', label: '音乐榜单', defaultTab: 'hot' },
  { id: 'regions', label: '地区语种', defaultTab: 'chinese' },
  { id: 'artists', label: '歌手专辑', defaultTab: 'artists' },
  { id: 'mv', label: '音乐视频', defaultTab: 'mv' },
  ...(IS_ANDROID_EXPORT ? [] : [{ id: 'podcast' as const, label: '中文播客', defaultTab: 'podcast' as const }]),
  { id: 'radio', label: '在线电台', defaultTab: 'radio' },
  ...(IS_ANDROID_EXPORT ? [] : [{ id: 'materials' as const, label: '音效素材', defaultTab: 'materials' as const }]),
];

const isRankTab = (tab: ChartTab) => RANK_SUB_TABS.includes(tab);
const isRegionTab = (tab: ChartTab) => REGION_SUB_TABS.includes(tab);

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
  soar: { label: '飙升榜', desc: '近期播放热度飙升最快单曲', gradient: 'from-indigo-500/25 via-violet-500/10 to-transparent' },
  new: { label: '新歌榜', desc: '每日最新发布热门单曲抢先听', gradient: 'from-rose-500/25 via-pink-500/10 to-transparent' },
  douyin: { label: '抖音榜', desc: '官方抖音热歌榜实时同步 · 自动匹配高清全曲音源', gradient: 'from-pink-500/25 via-rose-500/10 to-transparent' },
  rap: { label: '说唱榜', desc: '中文说唱热门单曲与嘻哈新作', gradient: 'from-orange-500/25 via-amber-500/10 to-transparent' },
  electronic: { label: '电音榜', desc: '全球电子音乐与节奏精选单曲', gradient: 'from-cyan-500/25 via-sky-500/10 to-transparent' },
  dance: { label: '舞曲榜', desc: '中文慢摇 DJ 与律动舞曲热单', gradient: 'from-fuchsia-500/25 via-pink-500/10 to-transparent' },
  guofeng: { label: '国风榜', desc: '古风戏腔与新国潮人气单曲', gradient: 'from-emerald-500/25 via-teal-500/10 to-transparent' },
  chinese: { label: '华语金曲', desc: '华语乐坛高人气流行单曲实时同步', gradient: 'from-amber-500/25 via-rose-500/10 to-transparent' },
  cantonese: { label: '粤语经典', desc: '香港粤语流行榜与经典港乐', gradient: 'from-violet-500/25 via-indigo-500/10 to-transparent' },
  west: { label: '欧美流行', desc: '欧美流行热单与高口碑单曲', gradient: 'from-sky-500/25 via-cyan-500/10 to-transparent' },
  jp: { label: '日语精选', desc: '日本流行 J-Pop 与热门动漫原声', gradient: 'from-pink-500/25 via-purple-500/10 to-transparent' },
  kr: { label: '韩语精选', desc: '韩国流行 K-Pop 人气榜单热歌', gradient: 'from-fuchsia-500/25 via-violet-500/10 to-transparent' },
  artists: { label: '歌手专辑', desc: '点击任意歌手查看 TA 的全部高清专辑与热门单曲', gradient: 'from-amber-500/25 via-rose-500/10 to-transparent' },
  mv: { label: '音乐视频', desc: '全网热门与最新官方高清 MV · 支持 1080P 蓝光在线观看与下载', gradient: 'from-violet-500/25 via-fuchsia-500/10 to-transparent' },
  podcast: { label: '中文播客', desc: '精选公开中文播客节目 · 支持科技/商业/文化/故事与自定义 RSS', gradient: 'from-amber-500/25 via-emerald-500/10 to-transparent' },
  radio: { label: '在线电台', desc: '国内高速直连电台 · 流行 / 老歌 / 粤语 / 轻音乐不间断收听', gradient: 'from-emerald-500/25 via-teal-500/10 to-transparent' },
  materials: { label: '音效素材', desc: '免费可商用背景音乐与短视频音效 · 支持中英文搜索、在线试听与 MP3 一键下载', gradient: 'from-teal-500/25 via-emerald-500/10 to-transparent' },
  favorites: { label: '我的收藏', desc: '保存在本机的个人红心收藏歌单', gradient: 'from-rose-500/25 via-amber-500/10 to-transparent' },
};

const SOURCE_FILTERS: Array<{ id: 'all' | Exclude<MusicPlatform, 'radio'>; label: string }> = [
  { id: 'all', label: '全平台' },
  { id: 'netease', label: '网易云' },
  { id: 'bilibili', label: 'B站音乐' },
  { id: 'audius', label: 'Audius' },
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
  const { style: spectrumStyle, label: spectrumLabel, cycleStyle: cycleSpectrumStyle } = useSpectrumStyle();
  const resolvedCover = useMusicStore((s) => s.resolvedCover);
  const lyrics = useMusicStore((s) => s.lyrics);
  const currentTime = useMusicStore((s) => s.currentTime);
  const duration = useMusicStore((s) => s.duration);
  const lyricsOpen = useMusicStore((s) => s.lyricsOpen);
  const quality = useMusicStore((s) => s.quality);
  const favorites = useMusicStore((s) => s.favorites);
  const customMusicApi = useMusicStore((s) => s.customMusicApi);
  const lxScripts = useMusicStore((s) => s.lxScripts);
  const activeLxScriptId = useMusicStore((s) => s.activeLxScriptId);
  const lxPriority = useMusicStore((s) => s.lxPriority);
  const playTrack = useMusicStore((s) => s.playTrack);
  const setPlaying = useMusicStore((s) => s.setPlaying);
  const playNext = useMusicStore((s) => s.playNext);
  const playPrev = useMusicStore((s) => s.playPrev);
  const tvActive = useTvMode();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search).get('q') || '';
    if (q) setActiveQuery(q);
  }, []);
  const toggleFavorite = useMusicStore((s) => s.toggleFavorite);
  const setQuality = useMusicStore((s) => s.setQuality);
  const setCustomMusicApi = useMusicStore((s) => s.setCustomMusicApi);
  const addLxScript = useMusicStore((s) => s.addLxScript);
  const removeLxScript = useMusicStore((s) => s.removeLxScript);
  const setActiveLxScript = useMusicStore((s) => s.setActiveLxScript);
  const setLxPriority = useMusicStore((s) => s.setLxPriority);
  const updateLxScriptSources = useMusicStore((s) => s.updateLxScriptSources);
  const setLyricsOpen = useMusicStore((s) => s.setLyricsOpen);
  const customPodcastFeeds = useMusicStore((s) => s.customPodcastFeeds);
  const addPodcastFeed = useMusicStore((s) => s.addPodcastFeed);
  const removePodcastFeed = useMusicStore((s) => s.removePodcastFeed);

  const [activePodcastId, setActivePodcastId] = useState<string>(DEFAULT_PODCAST_FEEDS[0].id);
  const [podcastUrlDraft, setPodcastUrlDraft] = useState('');
  const sidebarLyricsBoxRef = useRef<HTMLDivElement | null>(null);
  const sidebarActiveLyricRef = useRef<HTMLButtonElement | null>(null);
  const [sidebarSeeking, setSidebarSeeking] = useState<number | null>(null);

  const seekMusicTo = useCallback((targetSec: number) => {
    const dur = useMusicStore.getState().duration;
    if (!dur || dur <= 0) return;
    const clamped = Math.max(0, Math.min(dur, targetSec));
    useMusicStore.getState().setTime(clamped, dur);
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const ch = new BroadcastChannel(MUSIC_SYNC_CHANNEL);
        ch.postMessage({ type: 'seek', time: clamped });
        ch.close();
      } catch { /* ignore */ }
    }
    window.dispatchEvent(new CustomEvent('lumina:music-seek', { detail: { time: clamped } }));
  }, []);

  const sidebarActiveLyricIdx = useMemo(() => {
    if (!lyrics.length) return -1;
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].time <= currentTime + 0.25) idx = i;
      else break;
    }
    return idx;
  }, [lyrics, currentTime]);

  useEffect(() => {
    if (!lyricsOpen || sidebarActiveLyricIdx < 0) return;
    const box = sidebarLyricsBoxRef.current;
    const el = sidebarActiveLyricRef.current;
    if (!box || !el) return;
    const top = Math.max(0, el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2);
    box.scrollTo({ top, behavior: 'smooth' });
  }, [lyricsOpen, sidebarActiveLyricIdx]);
  const allPodcastFeeds: PodcastFeedItem[] = useMemo(
    () => [...customPodcastFeeds, ...DEFAULT_PODCAST_FEEDS],
    [customPodcastFeeds]
  );

  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | Exclude<MusicPlatform, 'radio'>>('all');
  const [activeTab, setActiveTab] = useState<ChartTab>('hot');
  const [lastRankTab, setLastRankTab] = useState<ChartTab>('hot');
  const [lastRegionTab, setLastRegionTab] = useState<ChartTab>('chinese');
  const [materialKind, setMaterialKind] = useState<MaterialKind>('bgm');
  const [materialCatId, setMaterialCatId] = useState<string>(BGM_CATEGORIES[0].id);
  const [materialTranslated, setMaterialTranslated] = useState<string>('');
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [apiBoxOpen, setApiBoxOpen] = useState(false);
  const [apiDraft, setApiDraft] = useState(customMusicApi);
  const [lxUrlDraft, setLxUrlDraft] = useState('');
  const [lxCodeDraft, setLxCodeDraft] = useState('');
  const [lxPasteOpen, setLxPasteOpen] = useState(false);
  const [lxImporting, setLxImporting] = useState(false);
  const [lxTestingId, setLxTestingId] = useState('');
  const [lxTestResults, setLxTestResults] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const lxFileInputRef = useRef<HTMLInputElement>(null);
  const activeLxScript = lxScripts.find((s) => s.id === activeLxScriptId) ?? null;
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
  const mvPanelRef = useRef<HTMLDivElement>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const mvAbortRef = useRef<AbortController | null>(null);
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
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setActiveQuery('');
      setActiveTab('artists');
      setSelectedAlbum(null);
      setSelectedArtist(artistName);
      setLoading(true);
      try {
        const res = await fetch(`/api/music/catalog?type=artist&name=${encodeURIComponent(artistName)}`, {
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error('拉取歌手专辑失败');
        const data = (await res.json()) as { albums?: MusicAlbum[]; topTracks?: MusicTrack[] };
        if (ctrl.signal.aborted) return;
        setArtistAlbums(data.albums ?? []);
        setTracks(data.topTracks ?? []);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        toast(err instanceof Error ? err.message : '拉取歌手主页失败', 'error');
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [toast]
  );

  const openAlbum = useCallback(
    async (album: MusicAlbum) => {
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setSelectedAlbum(album);
      setLoading(true);
      try {
        const res = await fetch(`/api/music/catalog?type=album&id=${encodeURIComponent(album.id)}`, {
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error('拉取专辑曲目失败');
        const data = (await res.json()) as { album?: MusicAlbum; tracks?: MusicTrack[] };
        if (ctrl.signal.aborted) return;
        if (data.album) setSelectedAlbum(data.album);
        setTracks(data.tracks ?? []);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        toast(err instanceof Error ? err.message : '拉取专辑详情失败', 'error');
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [toast]
  );

  const loadMvs = useCallback(
    async (opts: { mode?: MvBrowseMode | 'search'; area?: string; q?: string; offset?: number; append?: boolean }) => {
      mvAbortRef.current?.abort();
      const ctrl = new AbortController();
      mvAbortRef.current = ctrl;
      const targetOffset = opts.offset ?? 0;
      const append = Boolean(opts.append);
      const targetMode = opts.mode || mvMode;
      const targetArea = opts.area || mvArea;
      const mvCacheKey =
        !append && targetOffset === 0 && targetMode !== 'search'
          ? buildMusicMvCacheKey(targetMode, targetArea)
          : '';
      let showedCachedMv = false;
      if (mvCacheKey) {
        const hit = await getSmartCache<{ list: MusicMvItem[]; hasMore: boolean }>(mvCacheKey);
        if (ctrl.signal.aborted) return;
        if (hit && hit.data?.list?.length > 0) {
          showedCachedMv = true;
          setMvItems(hit.data.list);
          setMvOffset(hit.data.list.length);
          setMvHasMore(Boolean(hit.data.hasMore));
          setMvLoading(false);
          if (!hit.stale) return;
        }
      }
      if (append) setMvLoadingMore(true);
      else if (!showedCachedMv) setMvLoading(true);
      try {
        const sp = new URLSearchParams({
          mode: targetMode,
          area: targetArea,
          limit: '36',
          offset: String(targetOffset),
        });
        if (opts.q) sp.set('q', opts.q);
        const res = await fetch(`/api/music/mv?${sp.toString()}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error('MV 列表加载失败');
        const data = (await res.json()) as { list?: MusicMvItem[]; hasMore?: boolean };
        if (ctrl.signal.aborted) return;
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
        if (mvCacheKey && incoming.length > 0) {
          void setSmartCache(
            mvCacheKey,
            { list: incoming, hasMore: Boolean(data.hasMore) },
            { kind: 'music-mv', category: `mv-${targetMode}`, priority: 5 }
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!showedCachedMv) {
          toast(err instanceof Error ? err.message : 'MV 加载失败', 'error');
          if (!append) setMvItems([]);
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setMvLoading(false);
          setMvLoadingMore(false);
        }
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

      // 桌面原生应用主界面：MV 直接弹出点播单例独立无头窗口，不再打开页面内弹窗
      if (isDesktopApp() && !isStandalonePopup()) {
        try {
          const res = await fetch(`/api/music/mv?id=${encodeURIComponent(item.id)}`);
          if (!res.ok) throw new Error('获取 MV 播放地址失败');
          const detail = (await res.json()) as MusicMvDetail;
          if (!detail.qualities || detail.qualities.length === 0) {
            throw new Error('该 MV 暂无可用清晰度');
          }
          const preferred =
            opts?.br && detail.qualities.some((q) => q.br === opts.br)
              ? opts.br
              : detail.qualities[0].br;
          const mvStream = `/api/music/mv?stream=1&id=${encodeURIComponent(detail.id)}&br=${encodeURIComponent(preferred)}`;
          const watchHref = `/watch?source=mv&url=${encodeURIComponent(mvStream)}&title=${encodeURIComponent(`${detail.name} · ${detail.artist}`)}`;
          tryOpenDesktopVodWindow(watchHref, `${detail.name} · ${detail.artist}`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'MV 播放失败', 'error');
        }
        return;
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

  useBodyScrollLock(Boolean(activeMv));
  useFocusTrap(Boolean(activeMv), mvPanelRef, {
    onEscape: () => {
      if (tvActive) {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
          return;
        }
        setActiveMv(null);
        return;
      }
      minimizeMvToFloating();
    },
  });

  // TV 模式：打开 MV 时聚焦到播放容器而非顶部按钮，确保 OK 进全屏、←/→ 快进退、↑/↓ 切 MV 立即生效
  useEffect(() => {
    if (!tvActive || !activeMv) return;
    const t = setTimeout(() => {
      mvPanelRef.current?.focus();
    }, 60);
    return () => clearTimeout(t);
  }, [tvActive, activeMv?.id]);

  // TV 模式：高清 MV 遥控器播放控制（捕获阶段，与空间导航零冲突）
  useEffect(() => {
    if (!tvActive || !activeMv) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const onBtn = Boolean(target?.closest('button, a'));
      const vid = mvVideoRef.current;

      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else {
          setActiveMv(null);
        }
        return;
      }

      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        e.stopPropagation();
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else {
          void (mvPanelRef.current || vid)?.requestFullscreen?.().catch(() => {});
        }
        return;
      }

      if (e.key === ' ' || e.key === 'Spacebar') {
        if (!onBtn && vid) {
          e.preventDefault();
          e.stopPropagation();
          if (vid.paused) void vid.play().catch(() => {});
          else vid.pause();
        }
        return;
      }

      if (e.key === 'Enter' && !onBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (!document.fullscreenElement) {
          void (mvPanelRef.current || vid)?.requestFullscreen?.().catch(() => {});
        } else if (vid) {
          if (vid.paused) void vid.play().catch(() => {});
          else vid.pause();
        }
        return;
      }

      if (!onBtn && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && vid) {
        e.preventDefault();
        e.stopPropagation();
        const delta = e.key === 'ArrowLeft' ? -10 : 10;
        const maxDur = Number.isFinite(vid.duration) ? vid.duration : Infinity;
        vid.currentTime = Math.max(0, Math.min(maxDur, vid.currentTime + delta));
        return;
      }

      if (!onBtn && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && mvItems.length > 1) {
        e.preventDefault();
        e.stopPropagation();
        const curIdx = mvItems.findIndex((m) => m.id === activeMv.id);
        const delta = e.key === 'ArrowUp' ? -1 : 1;
        const nextIdx = curIdx === -1 ? 0 : (curIdx + delta + mvItems.length) % mvItems.length;
        const nextItem = mvItems[nextIdx];
        if (nextItem) void openMvPlayer(nextItem);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [tvActive, activeMv, mvItems, openMvPlayer]);

  const loadChart = useCallback(async (tab: ChartTab, forceRefresh = false) => {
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
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setLoading(true);
      try {
        const sp = new URLSearchParams({ type: 'radio' });
        if (forceRefresh) sp.set('refresh', '1');
        const res = await fetch(`/api/music/chart?${sp.toString()}`, { signal: ctrl.signal });
        const data = (await res.json()) as { list?: MusicTrack[] };
        if (!ctrl.signal.aborted) {
          setTracks(data.list && data.list.length > 0 ? data.list : CURATED_RADIO_STATIONS);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setTracks(CURATED_RADIO_STATIONS);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
      return;
    }
    if (tab === 'materials') {
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setLoading(true);
      try {
        const sp = new URLSearchParams({ kind: materialKind, cat: materialCatId });
        if (forceRefresh) sp.set('refresh', '1');
        const res = await fetch(`/api/music/materials?${sp.toString()}`, { signal: ctrl.signal });
        const data = (await res.json()) as { list?: MaterialAudioItem[]; error?: string };
        if (!res.ok) throw new Error(data.error || '素材加载失败');
        if (!ctrl.signal.aborted) {
          setMaterialTranslated('');
          setTracks(
            (data.list ?? []).map((item) => ({
              id: item.id,
              name: item.title,
              artist: item.author,
              album: [item.category, item.duration, item.license].filter(Boolean).join(' · '),
              source: 'audius',
              directUrl: item.audioUrl,
              playUrl: item.audioUrl,
            }))
          );
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        toast(err instanceof Error ? err.message : '素材加载失败', 'error');
        setTracks([]);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
      return;
    }
    if (tab === 'podcast') {
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setLoading(true);
      try {
        const chosen = allPodcastFeeds.find((f) => f.id === activePodcastId) ?? DEFAULT_PODCAST_FEEDS[0];
        const isPreset = DEFAULT_PODCAST_FEEDS.some((f) => f.id === chosen.id);
        const sp = isPreset
          ? new URLSearchParams({ id: chosen.id })
          : new URLSearchParams({ url: chosen.url });
        const res = await fetch(`/api/music/podcast?${sp.toString()}`, { signal: ctrl.signal });
        const data = (await res.json()) as { tracks?: MusicTrack[]; error?: string };
        if (!res.ok) throw new Error(data.error || '播客加载失败');
        if (!ctrl.signal.aborted) setTracks(data.tracks ?? []);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        toast(err instanceof Error ? err.message : '播客加载失败', 'error');
        setTracks([]);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
      return;
    }
    listAbortRef.current?.abort();
    const ctrl = new AbortController();
    listAbortRef.current = ctrl;
    const hasLx = Boolean(useMusicStore.getState().activeLxScriptId);
    const cacheKey = buildMusicChartCacheKey(tab, hasLx);
    let showedCached = false;
    const hit = forceRefresh ? null : await getSmartCache<MusicTrack[]>(cacheKey);
    if (ctrl.signal.aborted) return;
    if (hit && hit.data.length > 0) {
      showedCached = true;
      setTracks(hit.data);
      setLoading(false);
      if (!hit.stale) return;
    } else {
      setLoading(true);
    }
    try {
      const sp = new URLSearchParams({ type: tab });
      if (hasLx) sp.set('hasLx', '1');
      if (forceRefresh) sp.set('refresh', '1');
      const res = await fetch(`/api/music/chart?${sp.toString()}`, { signal: ctrl.signal });
      if (!res.ok) throw new Error('榜单加载失败');
      const data = (await res.json()) as { list?: MusicTrack[] };
      if (!ctrl.signal.aborted) {
        const list = data.list ?? [];
        setTracks(list);
        if (list.length > 0) {
          void setSmartCache(cacheKey, list, {
            kind: 'music-chart',
            category: `music-${tab}`,
            priority: tab === 'hot' || tab === 'douyin' ? 7 : 5,
          });
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!showedCached) setTracks(CURATED_RADIO_STATIONS);
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, [openArtist, selectedArtist, loadMvs, mvMode, mvArea, activePodcastId, allPodcastFeeds, materialKind, materialCatId, toast]);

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
      if (activeTab === 'materials') {
        listAbortRef.current?.abort();
        const ctrl = new AbortController();
        listAbortRef.current = ctrl;
        setLoading(true);
        try {
          const sp = new URLSearchParams({ kind: materialKind, q });
          const res = await fetch(`/api/music/materials?${sp.toString()}`, { signal: ctrl.signal });
          const data = (await res.json()) as { list?: MaterialAudioItem[]; translatedQuery?: string; error?: string };
          if (!res.ok) throw new Error(data.error || '素材搜索失败');
          if (!ctrl.signal.aborted) {
            setMaterialTranslated(data.translatedQuery && data.translatedQuery !== q ? data.translatedQuery : '');
            setTracks(
              (data.list ?? []).map((item) => ({
                id: item.id,
                name: item.title,
                artist: item.author,
                album: [item.category, item.duration, item.license].filter(Boolean).join(' · '),
                source: 'audius',
                directUrl: item.audioUrl,
                playUrl: item.audioUrl,
              }))
            );
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          toast(err instanceof Error ? err.message : '素材搜索失败', 'error');
        } finally {
          if (!ctrl.signal.aborted) setLoading(false);
        }
        return;
      }
      listAbortRef.current?.abort();
      const ctrl = new AbortController();
      listAbortRef.current = ctrl;
      setLoading(true);
      try {
        const st = useMusicStore.getState();
        const sp = new URLSearchParams({ q, source: src });
        if (st.customMusicApi) sp.set('api', st.customMusicApi);
        if (st.activeLxScriptId) sp.set('hasLx', '1');
        const res = await fetch(`/api/music/search?${sp.toString()}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error('音乐搜索失败');
        const data = (await res.json()) as { list?: MusicTrack[] };
        if (!ctrl.signal.aborted) setTracks(data.list ?? []);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        toast(err instanceof Error ? err.message : '音乐搜索失败', 'error');
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [toast, activeTab, loadMvs, materialKind]
  );

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      mvAbortRef.current?.abort();
    };
  }, []);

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

  const importLxFromCode = useCallback(
    async (code: string, sourceUrl?: string) => {
      const trimmed = code.trim();
      if (!trimmed) {
        toast('脚本内容不能为空', 'warning');
        return;
      }
      const meta = parseLxScriptMeta(trimmed);
      const id = `lx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const draft: LxSourceScript = {
        id,
        name: meta.name,
        version: meta.version,
        author: meta.author,
        description: meta.description,
        homepage: meta.homepage,
        sourceUrl,
        code: trimmed,
        supportedSources: [],
        updatedAt: Date.now(),
      };
      setLxImporting(true);
      try {
        const supported = await inspectLxScript(draft);
        draft.supportedSources = supported;
        addLxScript(draft, true);
        if (supported.length > 0) updateLxScriptSources(draft.id, supported);
        setLxPasteOpen(false);
        setLxCodeDraft('');
        setLxUrlDraft('');
        toast(`已启用洛雪音源「${draft.name}」`, 'success');
      } catch (err) {
        toast(err instanceof Error ? err.message : '洛雪脚本初始化失败，请检查脚本格式', 'error');
      } finally {
        setLxImporting(false);
      }
    },
    [addLxScript, updateLxScriptSources, toast]
  );

  const importLxFromUrl = useCallback(async () => {
    const url = lxUrlDraft.trim();
    if (!/^https?:\/\//i.test(url)) {
      toast('请输入以 http:// 或 https:// 开头的 .js 脚本地址', 'warning');
      return;
    }
    setLxImporting(true);
    try {
      const res = await fetch(`/api/music/lx-proxy?action=fetch-script&url=${encodeURIComponent(url)}`);
      const data = (await res.json()) as { ok?: boolean; code?: string; error?: string };
      if (!res.ok || !data.code) throw new Error(data.error || '拉取脚本失败');
      await importLxFromCode(data.code, url);
    } catch (err) {
      toast(err instanceof Error ? err.message : '远程脚本导入失败', 'error');
      setLxImporting(false);
    }
  }, [lxUrlDraft, importLxFromCode, toast]);

  const handleTestLx = useCallback(
    async (script: LxSourceScript) => {
      setLxTestingId(script.id);
      const res = await testLxScript(script);
      setLxTestingId('');
      if (res.supportedSources.length > 0) {
        updateLxScriptSources(script.id, res.supportedSources);
      }
      if (res.ok && res.resolvedUrl) {
        setLxTestResults((prev) => ({
          ...prev,
          [script.id]: { ok: true, msg: `握手成功 (${res.latencyMs}ms) · 已成功解析示例音频` },
        }));
      } else if (res.ok) {
        setLxTestResults((prev) => ({
          ...prev,
          [script.id]: { ok: true, msg: `脚本握手正常 (${res.latencyMs}ms) · 等待实测点播` },
        }));
      } else {
        setLxTestResults((prev) => ({
          ...prev,
          [script.id]: { ok: false, msg: res.error || '测试未通过' },
        }));
      }
    },
    [updateLxScriptSources]
  );

  const triggerDownload = async (t: MusicTrack) => {
    if (t.isRadio) {
      toast('在线广播电台为实时流，暂不支持下载', 'info');
      return;
    }
    let lxUrl: string | null = null;
    if (activeLxScript && (lxPriority || t.isVip || t.source === 'kuwo')) {
      lxUrl = await resolveTrackWithLxScript(activeLxScript, t, quality);
    }
    const sp = new URLSearchParams({
      id: t.id,
      source: t.source,
      br: quality,
      title: t.name,
      artist: t.artist,
      download: '1',
      filename: `${t.name} - ${t.artist}`,
    });
    if (lxUrl) {
      sp.set('playUrl', lxUrl);
      sp.set('lxResolved', '1');
    } else if (t.directUrl) {
      sp.set('playUrl', t.directUrl);
      sp.set('allowShort', '1');
    } else if (t.playUrl) {
      sp.set('playUrl', t.playUrl);
    }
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
    !activeQuery &&
    activeTab !== 'radio' &&
    activeTab !== 'podcast' &&
    activeTab !== 'artists' &&
    activeTab !== 'mv' &&
    activeTab !== 'materials'
      ? tracks.slice(0, 5)
      : [];

  if (tvActive) {
    const tvTabs: ChartTab[] = [
      'hot', 'soar', 'new', 'douyin', 'rap', 'electronic', 'dance', 'guofeng',
      'chinese', 'cantonese', 'west', 'jp', 'kr',
      'mv', ...(IS_ANDROID_EXPORT ? [] : ['podcast' as const]), 'radio', 'favorites',
    ];
    let activeLyricIdx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].time <= currentTime + 0.25) activeLyricIdx = i;
      else break;
    }
    const visibleLyrics =
      lyrics.length > 0
        ? lyrics.slice(Math.max(0, activeLyricIdx - 2), Math.max(0, activeLyricIdx - 2) + 7)
        : [];
    const tvCover = currentTrack
      ? resolvedCover || currentTrack.coverUrl
        ? `/api/music/pic?url=${encodeURIComponent(resolvedCover || currentTrack.coverUrl || '')}&q=${encodeURIComponent(`${currentTrack.name} ${currentTrack.artist}`)}`
        : ''
      : '';

    return (
      <div className="h-screen overflow-hidden flex flex-col bg-surface px-6 py-5 gap-4">
        <Header showSearch={false} />
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {tvTabs.map((t) => {
              const active = activeTab === t;
              return (
                <button
                  key={t}
                  type="button"
                  data-tv-focus="1"
                  onClick={() => {
                    setActiveQuery('');
                    setActiveTab(t);
                  }}
                  className={cn(
                    'px-4 py-2 rounded-xl text-sm font-medium transition-all',
                    active ? 'bg-accent text-on-accent font-semibold shadow-md' : 'bg-chip text-muted hover:text-content'
                  )}
                >
                  {CHART_META[t].label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-tv-focus="1"
              onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-tv-search', { detail: { scope: 'music' } }))}
              className="px-4 py-2 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
            >
              {activeTab === 'mv' ? '遥控搜 MV' : '遥控搜歌'}
            </button>
            {activeTab !== 'mv' && (
              <button
                type="button"
                data-tv-focus="1"
                onClick={cycleSpectrumStyle}
                className={cn(
                  'px-3.5 py-2 rounded-xl text-sm font-medium border',
                  spectrumStyle !== 'off'
                    ? 'bg-accent/15 border-accent/40 text-accent'
                    : 'bg-chip border-line text-muted'
                )}
              >
                动效 · {spectrumLabel}
              </button>
            )}
            {activeTab !== 'mv' && tracks.length > 0 && (
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => playTrack(tracks[0], tracks)}
                className="btn-primary px-5 py-2 text-sm font-semibold"
              >
                播放全部 ({tracks.length})
              </button>
            )}
          </div>
        </div>

        {activeTab === 'mv' ? (
          <div className="flex-1 flex flex-col min-h-0 gap-3 overflow-hidden">
            {/* MV 模式与地区筛选条 */}
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {MV_MODES.map((m) => {
                  const active = mvMode === m.id && !activeQuery;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      data-tv-focus="1"
                      onClick={() => {
                        setActiveQuery('');
                        setMvMode(m.id);
                      }}
                      className={cn(
                        'px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all',
                        active ? 'bg-accent text-on-accent font-semibold' : 'bg-chip text-muted hover:text-content'
                      )}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {MV_AREAS.map((area) => {
                  const active = mvArea === area && !activeQuery;
                  return (
                    <button
                      key={area}
                      type="button"
                      data-tv-focus="1"
                      onClick={() => {
                        setActiveQuery('');
                        setMvArea(area);
                      }}
                      className={cn(
                        'px-3 py-1 rounded-lg text-xs transition-all',
                        active ? 'bg-accent text-on-accent font-semibold' : 'bg-chip/80 text-muted hover:text-content'
                      )}
                    >
                      {area}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* MV 大屏海报网格 */}
            <div className="flex-1 min-h-0 overflow-y-auto pr-1">
              {mvLoading && mvItems.length === 0 ? (
                <LoadingState label="正在加载高清 MV..." />
              ) : mvItems.length === 0 ? (
                <EmptyState title="暂无高清 MV" description="请切换上方分类或地区查看" />
              ) : (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4 pb-4">
                    {mvItems.map((mv) => (
                      <button
                        key={mv.id}
                        type="button"
                        data-tv-focus="1"
                        onClick={() => void openMvPlayer(mv)}
                      onMouseEnter={() => {
                        void fetch(`/api/music/mv?id=${encodeURIComponent(mv.id)}`).catch(() => {});
                      }}
                        className="card group text-left rounded-2xl overflow-hidden bg-surface-raised/60 border border-line/70 flex flex-col"
                      >
                        <div className="relative aspect-video w-full bg-chip overflow-hidden">
                          {mv.coverUrl && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={`/api/music/pic?url=${encodeURIComponent(mv.coverUrl)}`}
                              alt={mv.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          )}
                          {mv.durationMs > 0 && (
                            <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-xs text-white tabular-nums">
                              {formatMvDuration(mv.durationMs)}
                            </span>
                          )}
                          {mv.playCount > 0 && (
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/65 text-xs text-white/90 tabular-nums">
                              ▶ {formatPlayCount(mv.playCount)}
                            </span>
                          )}
                        </div>
                        <div className="p-3 min-w-0">
                          <div className="text-sm font-semibold text-content truncate">{mv.name}</div>
                          <div className="text-xs text-faint truncate mt-0.5">{mv.artist}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                  {mvHasMore && (
                    <div className="flex justify-center pb-6">
                      <button
                        type="button"
                        data-tv-focus="1"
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
                        className="px-6 py-2.5 rounded-xl bg-chip hover:bg-chip-hover text-sm text-content font-medium disabled:opacity-50"
                      >
                        {mvLoadingMore ? '加载中…' : '加载更多 MV'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
        <div className="flex-1 flex flex-row gap-5 min-h-0 overflow-hidden">
          {/* 左侧：100% 锁定视口高度的大行距歌单（用 flex 替代 CSS Grid 防止 Chromium <87 把右侧歌词与播控撑出屏幕） */}
          <div className="flex-[7] min-w-0 h-full min-h-0 bg-surface-raised/50 border border-line/70 rounded-2xl p-4 overflow-y-auto space-y-1.5">
            {loading && tracks.length === 0 ? (
              <LoadingState />
            ) : tracks.length === 0 ? (
              <EmptyState title="当前榜单暂无可播歌曲" description="按方向键切换上方其他音乐榜单" />
            ) : (
              tracks.map((t, idx) => {
                const isCur = currentTrack?.id === t.id && currentTrack?.source === t.source;
                return (
                  <button
                    key={`${t.source}:${t.id}:${idx}`}
                    type="button"
                    data-tv-focus="1"
                    onClick={() => playTrack(t, tracks, idx)}
                    className={cn(
                      'relative overflow-hidden w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl text-left transition-all',
                      isCur
                        ? 'bg-accent text-on-accent font-semibold shadow-md'
                        : 'bg-surface/60 hover:bg-chip text-content'
                    )}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <span className={cn('w-7 text-center text-sm tabular-nums shrink-0', isCur ? 'text-on-accent' : 'text-faint')}>
                        {isCur && playing ? '▶' : idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-base font-medium truncate">{t.name}</div>
                        <div className={cn('text-xs truncate mt-0.5', isCur ? 'text-on-accent/80' : 'text-faint')}>
                          {t.artist}{t.album ? ` · ${t.album}` : ''}
                        </div>
                      </div>
                    </div>
                    <span className={cn('text-xs shrink-0', isCur ? 'text-on-accent/90' : 'text-faint')}>
                      {MUSIC_PLATFORM_LABELS[t.source] || t.source}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* 右侧：客厅大屏封面 + 同步大号歌词 + 遥控播控 + 全宽底部音频律动频谱 */}
          <div className="relative overflow-hidden flex-[5] min-w-0 h-full min-h-0 bg-surface-raised/60 border border-line/70 rounded-2xl p-5 flex flex-col items-center justify-between gap-3">
            {currentTrack && spectrumStyle !== 'off' && (
              <div className="absolute left-0 right-0 bottom-0 h-32 pointer-events-none overflow-hidden opacity-45">
                <MusicSpectrum playing={playing} bars={44} />
              </div>
            )}
            {currentTrack ? (
              <>
                <div className="relative z-10 shrink-0 flex flex-col items-center text-center gap-2.5 w-full">
                  <div className="w-32 h-32 rounded-2xl bg-chip border border-line/70 overflow-hidden shadow-2xl flex items-center justify-center">
                    {tvCover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={tvCover} alt={currentTrack.name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-5xl text-accent">♪</span>
                    )}
                  </div>
                  <div className="w-full">
                    <h2 className="text-lg font-bold text-content truncate">{currentTrack.name}</h2>
                    <p className="text-xs text-faint truncate mt-0.5">{currentTrack.artist}</p>
                  </div>
                </div>

                {/* 大号同步滚动歌词 */}
                <div className="relative z-10 w-full flex-1 min-h-0 overflow-hidden flex flex-col items-center justify-center gap-1.5 py-1 text-center">
                  {visibleLyrics.length > 0 ? (
                    visibleLyrics.slice(0, 5).map((line, i) => {
                      const realIdx = Math.max(0, activeLyricIdx - 2) + i;
                      const isCurLine = realIdx === activeLyricIdx;
                      return (
                        <p
                          key={`${line.time}-${i}`}
                          className={cn(
                            'w-full truncate px-2 transition-all duration-200',
                            isCurLine
                              ? 'text-lg font-bold text-accent'
                              : 'text-sm text-faint/80'
                          )}
                        >
                          {line.text}
                        </p>
                      );
                    })
                  ) : (
                    <p className="text-sm text-faint">纯音乐或暂无同步歌词</p>
                  )}
                </div>

                {/* 进度条 + 遥控大播控按钮 */}
                <div className="relative z-10 shrink-0 w-full space-y-2.5">
                  <div className="flex items-center gap-3 text-xs text-faint tabular-nums">
                    <span>{formatTime(currentTime)}</span>
                    <div className="flex-1 h-1.5 rounded-full bg-chip overflow-hidden">
                      <div
                        className="h-full bg-accent transition-all"
                        style={{ width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%` }}
                      />
                    </div>
                    <span>{formatTime(duration)}</span>
                  </div>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      data-tv-focus="1"
                      onClick={playPrev}
                      className="px-4 py-2 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
                    >
                      上一首
                    </button>
                    <button
                      type="button"
                      data-tv-focus="1"
                      onClick={() => setPlaying(!playing)}
                      className="px-6 py-2 rounded-xl bg-accent text-on-accent text-sm font-bold shadow-lg"
                    >
                      {playing ? '暂停' : '播放'}
                    </button>
                    <button
                      type="button"
                      data-tv-focus="1"
                      onClick={playNext}
                      className="px-4 py-2 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
                    >
                      下一首
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="relative z-10 flex-1 flex flex-col items-center justify-center text-center gap-2 text-faint">
                <span className="text-5xl text-accent/60">♪</span>
                <p className="text-base text-content font-medium">选择左侧任意歌曲开始播放</p>
                <p className="text-xs">支持客厅大屏同步歌词、律动频谱与连续播控</p>
              </div>
            )}
          </div>
        </div>
        )}

        {/* TV 模式：全屏高清 MV 影院（无悬浮小窗） */}
        {activeMv && (
          <div
            ref={mvPanelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`正在播放 MV：${activeMv.name}`}
            className="fixed top-0 right-0 bottom-0 left-0 z-50 bg-black flex flex-col outline-none"
          >
            <div className="shrink-0 flex items-center justify-between gap-4 px-6 py-3 bg-gradient-to-b from-black/90 to-black/40 border-b border-white/10">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-white truncate">{activeMv.name}</h3>
                <p className="text-xs text-white/70 truncate">
                  {activeMv.artist}
                  {activeMv.playCount > 0 ? ` · ${formatPlayCount(activeMv.playCount)} 次播放` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {activeMv.qualities.map((q) => (
                  <button
                    key={q.br}
                    type="button"
                    data-tv-focus="1"
                    onClick={() => {
                      mvInitialTimeRef.current = mvVideoRef.current?.currentTime || 0;
                      setActiveMvBr(q.br);
                    }}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-medium',
                      activeMvBr === q.br
                        ? 'bg-accent text-on-accent font-semibold'
                        : 'bg-white/10 text-white/80 hover:bg-white/20'
                    )}
                  >
                    {q.br}P
                  </button>
                ))}
                <button
                  type="button"
                  data-tv-focus="1"
                  onClick={() => setActiveMv(null)}
                  className="px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium"
                >
                  退出 MV
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex items-center justify-center bg-black">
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

            <div className="shrink-0 px-6 py-2 bg-black/80 text-center text-xs text-white/60">
              OK 全屏/暂停 · ←/→ 快退/快进 10s · ↑/↓ 切换上/下首 MV · F 全屏 · 返回键退出
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-surface">
      <Header showSearch={false} />

      <div className="flex-1 flex min-h-0">
        {/* 左侧音乐平台导航栏（类似 Apple Music / 网易云桌面端） */}
        <aside className="hidden lg:flex w-[228px] shrink-0 flex-col border-r border-line/70 bg-surface-raised/40 px-3 py-5 justify-between sticky top-14 h-[calc(100vh-3.5rem)] overflow-y-auto scrollbar-thin">
          <div className="space-y-6">
            <div>
              <p className="px-3 mb-2 text-xs font-semibold uppercase tracking-wider text-faint">
                发现音乐
              </p>
              <nav className="space-y-1">
                {SIDEBAR_DISCOVER_ITEMS.map((item) => {
                  const active =
                    !activeQuery &&
                    (item.id === 'ranks'
                      ? isRankTab(activeTab)
                      : item.id === 'regions'
                        ? isRegionTab(activeTab)
                        : activeTab === item.defaultTab);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveQuery('');
                        if (item.id === 'ranks') {
                          setActiveTab(lastRankTab);
                        } else if (item.id === 'regions') {
                          setActiveTab(lastRegionTab);
                        } else {
                          setActiveTab(item.defaultTab);
                        }
                      }}
                      className={cn(
                        'w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm transition-colors',
                        active
                          ? 'bg-accent text-on-accent font-semibold shadow-sm'
                          : 'text-muted hover:text-content hover:bg-hover'
                      )}
                    >
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div>
              <p className="px-3 mb-2 text-xs font-semibold uppercase tracking-wider text-faint">
                我的音乐
              </p>
              <nav className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveQuery('');
                    setActiveTab('favorites');
                  }}
                  className={cn(
                    'w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm transition-colors',
                    !activeQuery && activeTab === 'favorites'
                      ? 'bg-accent text-on-accent font-semibold shadow-sm'
                      : 'text-muted hover:text-content hover:bg-hover'
                  )}
                >
                  <span>我的收藏</span>
                  {favorites.length > 0 && (
                    <span className="text-xs tabular-nums opacity-80">{favorites.length}</span>
                  )}
                </button>
              </nav>
            </div>
          </div>

          {/* 侧栏底部：利用空白空间展开同步滚动歌词 + 当前播放迷你卡片 */}
          {currentTrack && (
            <div className="mt-auto pt-4 space-y-2">
              {lyricsOpen && (
                <div className="rounded-xl border border-line/70 bg-card/90 overflow-hidden flex flex-col">
                  <div className="flex items-center justify-between px-3 py-2 border-b border-line/50 text-[11px]">
                    <span className="font-semibold text-content truncate">同步歌词</span>
                    <button
                      type="button"
                      onClick={() => setLyricsOpen(false)}
                      className="text-faint hover:text-content transition-colors shrink-0"
                    >
                      收起
                    </button>
                  </div>
                  <div
                    ref={sidebarLyricsBoxRef}
                    className="relative h-56 overflow-y-auto px-3 py-3 space-y-2 text-center scrollbar-thin"
                  >
                    {lyrics.length === 0 ? (
                      <p className="text-xs text-faint py-16">
                        {currentTrack.isRadio ? '在线广播电台暂无歌词' : '暂无同步歌词 / 纯音乐'}
                      </p>
                    ) : (
                      lyrics.map((line, i) => (
                        <button
                          key={`${line.time}-${i}`}
                          type="button"
                          ref={i === sidebarActiveLyricIdx ? sidebarActiveLyricRef : undefined}
                          onClick={() => seekMusicTo(line.time)}
                          title="点击跳转到这句歌词"
                          className={cn(
                            'block w-full text-xs leading-relaxed transition-all hover:text-content',
                            i === sidebarActiveLyricIdx
                              ? 'text-accent font-semibold scale-[1.02]'
                              : 'text-muted/70'
                          )}
                        >
                          {line.text}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-line/70 bg-card p-2.5 space-y-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-lg bg-chip overflow-hidden shrink-0">
                    <MusicCoverImg
                      key={`${currentTrack.source}:${currentTrack.id}:${resolvedCover || currentTrack.coverUrl || ''}`}
                      src={resolvedCover ? `/api/music/pic?url=${encodeURIComponent(resolvedCover)}&q=${encodeURIComponent(`${currentTrack.name} ${currentTrack.artist}`)}` : buildCoverProxy(currentTrack)}
                      alt={currentTrack.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-content truncate">{currentTrack.name}</p>
                    <p className="text-xs text-faint truncate">{currentTrack.artist}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLyricsOpen(!lyricsOpen)}
                    className={cn(
                      'shrink-0 text-xs px-2 py-1 rounded-md transition-colors',
                      lyricsOpen ? 'bg-accent text-on-accent' : 'bg-accent/15 text-accent hover:bg-accent hover:text-white'
                    )}
                    title="在左侧栏展开/收起同步歌词"
                  >
                    歌词
                  </button>
                </div>
                {!currentTrack.isRadio && duration > 0 && (
                  <div className="space-y-1">
                    {(() => {
                      const shownTime = sidebarSeeking ?? currentTime;
                      const pct = Math.min(100, (shownTime / duration) * 100);
                      return (
                        <>
                          <div className="relative h-3 flex items-center group cursor-pointer" title="点击或拖动调整播放进度">
                            <div className="w-full h-1 group-hover:h-1.5 rounded-full bg-chip overflow-hidden transition-[height] pointer-events-none">
                              <div
                                className="h-full bg-accent rounded-full transition-[width] duration-75"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={duration}
                              step={0.5}
                              value={Math.min(duration, shownTime)}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setSidebarSeeking(val);
                                seekMusicTo(val);
                              }}
                              onPointerUp={() => setSidebarSeeking(null)}
                              onKeyUp={() => setSidebarSeeking(null)}
                              onBlur={() => setSidebarSeeking(null)}
                              aria-label="歌曲播放进度"
                              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                            />
                            <div
                              className="pointer-events-none absolute w-2.5 h-2.5 rounded-full bg-white border-2 border-accent shadow -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity"
                              style={{ left: `${pct}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-faint tabular-nums">
                            <span className="truncate text-accent/85 max-w-[110px]">
                              {sidebarActiveLyricIdx >= 0 ? lyrics[sidebarActiveLyricIdx].text : '♪ 播放中'}
                            </span>
                            <span className="shrink-0">{formatTime(shownTime)} / {formatTime(duration)}</span>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>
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
                      : activeTab === 'materials'
                        ? '搜索免费商用配乐或音效（支持中文，如：转场、鼓掌、雨声、史诗、钢琴、搞笑）...'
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

              <button
                type="button"
                onClick={() => setApiBoxOpen((v) => !v)}
                className={cn(
                  'h-9 px-2.5 rounded-xl border text-xs transition-colors inline-flex items-center gap-1.5',
                  apiBoxOpen || activeLxScript
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-line/60 bg-chip text-muted hover:text-content'
                )}
                title="扩展音源（内置音源已自动保活开箱即用，可按需导入洛雪无损脚本）"
              >
                <Icon name="gear" className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{activeLxScript ? '洛雪无损' : '扩展音源'}</span>
              </button>
            </div>
          </div>

          {/* 移动端横向频道切换 */}
          <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
            {SIDEBAR_DISCOVER_ITEMS.map((item) => {
              const active =
                !activeQuery &&
                (item.id === 'ranks'
                  ? isRankTab(activeTab)
                  : item.id === 'regions'
                    ? isRegionTab(activeTab)
                    : activeTab === item.defaultTab);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveQuery('');
                    if (item.id === 'ranks') setActiveTab(lastRankTab);
                    else if (item.id === 'regions') setActiveTab(lastRegionTab);
                    else setActiveTab(item.defaultTab);
                  }}
                  className={cn(
                    'shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                    active ? 'bg-accent text-on-accent' : 'bg-chip text-muted hover:text-content'
                  )}
                >
                  {item.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setActiveQuery('');
                setActiveTab('favorites');
              }}
              className={cn(
                'shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                !activeQuery && activeTab === 'favorites'
                  ? 'bg-accent text-on-accent'
                  : 'bg-chip text-muted hover:text-content'
              )}
            >
              我的收藏
            </button>
          </div>

          {apiBoxOpen && (
            <div className="rounded-2xl border border-line/70 bg-card p-4 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-content">扩展音源设置（可选）</h2>
                  <p className="text-xs text-faint mt-0.5">
                    内置音源已接入云端每日自动测活节点与全曲兜底，不配置也能直接畅听与下载；仅在需导入第三方洛雪 <code className="text-accent">.js</code> 无损脚本或自建节点时配置。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setApiBoxOpen(false)}
                  className="px-2.5 py-1 rounded-lg bg-chip text-muted hover:text-content"
                >
                  收起
                </button>
              </div>

              {/* 洛雪自定义音源 (.js) 区域 */}
              <div className="rounded-xl border border-line/60 bg-surface-raised/60 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-content">洛雪自定义音源 (.js)</span>
                    {activeLxScript && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[11px]">
                        当前启用：{activeLxScript.name}
                      </span>
                    )}
                  </div>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-muted">
                    <input
                      type="checkbox"
                      checked={lxPriority}
                      onChange={(e) => setLxPriority(e.target.checked)}
                      className="rounded border-line accent-amber-500"
                    />
                    <span>优先使用洛雪音源解析（关闭则仅作失败/会员歌兜底）</span>
                  </label>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    ref={lxFileInputRef}
                    type="file"
                    accept=".js,.txt"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      const text = await file.text();
                      await importLxFromCode(text);
                    }}
                  />
                  <button
                    type="button"
                    disabled={lxImporting}
                    onClick={() => lxFileInputRef.current?.click()}
                    className="btn-ghost btn-sm border border-line shrink-0"
                  >
                    选择本地 .js 文件
                  </button>
                  <button
                    type="button"
                    onClick={() => setLxPasteOpen((v) => !v)}
                    className="btn-ghost btn-sm border border-line shrink-0"
                  >
                    {lxPasteOpen ? '收起代码框' : '粘贴脚本代码'}
                  </button>
                  <input
                    type="url"
                    value={lxUrlDraft}
                    onChange={(e) => setLxUrlDraft(e.target.value)}
                    placeholder="或粘贴洛雪音源 .js 的 Raw 直链 URL（https://...）"
                    className="input h-8 flex-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={lxImporting}
                    onClick={() => void importLxFromUrl()}
                    className="btn-primary btn-sm shrink-0 disabled:opacity-50"
                  >
                    {lxImporting ? '导入中...' : '从 URL 导入'}
                  </button>
                </div>

                {lxPasteOpen && (
                  <div className="space-y-2 pt-1">
                    <textarea
                      value={lxCodeDraft}
                      onChange={(e) => setLxCodeDraft(e.target.value)}
                      rows={6}
                      placeholder="//@name 我的洛雪音源&#10;//@version 1.0.0&#10;const { EVENT_NAMES, on, send, request } = globalThis.lx..."
                      className="input w-full py-2 font-mono text-xs leading-relaxed"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setLxPasteOpen(false);
                          setLxCodeDraft('');
                        }}
                        className="btn-ghost btn-sm"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={lxImporting}
                        onClick={() => void importLxFromCode(lxCodeDraft)}
                        className="btn-primary btn-sm disabled:opacity-50"
                      >
                        {lxImporting ? '解析中...' : '解析并启用'}
                      </button>
                    </div>
                  </div>
                )}

                {lxScripts.length === 0 ? (
                  <p className="text-xs text-faint">
                    暂未添加洛雪音源脚本。导入后可配合内置网易云 / B站音乐 / Audius 使用，自动保留并解锁更多 VIP 与无损曲目。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {lxScripts.map((sc) => {
                      const isActive = sc.id === activeLxScriptId;
                      const testRes = lxTestResults[sc.id];
                      return (
                        <div
                          key={sc.id}
                          className={cn(
                            'rounded-xl border p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2',
                            isActive ? 'border-accent/60 bg-accent/5' : 'border-line/60 bg-surface/50'
                          )}
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-content">{sc.name}</span>
                              {sc.version && (
                                <span className="px-1.5 py-0.5 rounded bg-chip text-[11px] text-faint">
                                  {sc.version}
                                </span>
                              )}
                              {sc.author && <span className="text-xs text-faint">by {sc.author}</span>}
                              {sc.supportedSources?.map((code) => (
                                <span
                                  key={code}
                                  className="px-1.5 py-0.5 rounded bg-accent/15 text-accent text-[11px]"
                                >
                                  {LX_SOURCE_LABELS[code] || code}
                                </span>
                              ))}
                            </div>
                            {sc.description && <p className="text-xs text-muted line-clamp-1">{sc.description}</p>}
                            {testRes && (
                              <p className={cn('text-xs', testRes.ok ? 'text-emerald-400' : 'text-rose-400')}>
                                {testRes.msg}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={lxTestingId === sc.id}
                              onClick={() => void handleTestLx(sc)}
                              className="px-2.5 py-1 rounded-lg bg-chip text-muted hover:text-content disabled:opacity-50"
                            >
                              {lxTestingId === sc.id ? '测试中...' : '测试'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveLxScript(isActive ? '' : sc.id)}
                              className={cn(
                                'px-2.5 py-1 rounded-lg font-medium transition-colors',
                                isActive
                                  ? 'bg-accent text-on-accent'
                                  : 'bg-chip text-content hover:bg-accent/20'
                              )}
                            >
                              {isActive ? '已启用（点击停用）' : '启用'}
                            </button>
                            <button
                              type="button"
                              onClick={() => removeLxScript(sc.id)}
                              className="px-2 py-1 rounded-lg bg-chip text-faint hover:text-rose-400"
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 自定义 Meting 接口 */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <span className="text-muted shrink-0">自定义 Meting 节点：</span>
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
                    toast(apiDraft.trim() ? '已保存自定义 Meting 节点' : '已恢复内置多节点音乐源', 'success');
                  }}
                >
                  保存
                </button>
              </div>
            </div>
          )}

          {/* 音乐榜单 / 地区语种 二级横向子分类标签条 */}
          {!activeQuery && (isRankTab(activeTab) || isRegionTab(activeTab)) && (
            <section className="flex flex-wrap items-center gap-2">
              {(isRankTab(activeTab) ? RANK_SUB_TABS : REGION_SUB_TABS).map((sub) => {
                const active = activeTab === sub;
                return (
                  <button
                    key={sub}
                    type="button"
                    onClick={() => {
                      setActiveTab(sub);
                      if (isRankTab(sub)) setLastRankTab(sub);
                      if (isRegionTab(sub)) setLastRegionTab(sub);
                    }}
                    className={cn(
                      'px-3.5 py-1.5 rounded-full text-xs font-medium transition-all',
                      active
                        ? 'bg-accent text-on-accent font-semibold shadow-sm'
                        : 'bg-chip text-muted hover:text-content hover:bg-hover'
                    )}
                  >
                    {CHART_META[sub].label}
                  </button>
                );
              })}
            </section>
          )}

          {/* 歌单/榜单 Hero 头部（紧凑精致版） */}
          <section
            className={cn(
              'relative rounded-2xl border border-line/70 bg-gradient-to-r p-4 sm:p-5 overflow-hidden',
              activeQuery ? 'from-accent/20 via-surface-raised to-surface-raised' : heroMeta.gradient
            )}
          >
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-surface-raised border border-white/10 shadow-xl overflow-hidden shrink-0">
                <MusicCoverImg src={heroCover} alt={heroMeta.label} className="w-full h-full object-cover" />
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-0.5 rounded-full bg-surface/70 text-accent border border-accent/25">
                  {selectedAlbum
                    ? `专辑 · ${selectedAlbum.releaseYear || '精选'}`
                    : selectedArtist
                      ? '歌手主页 · 全部专辑'
                      : activeQuery
                        ? '全网聚合搜索'
                        : isRankTab(activeTab)
                          ? '音乐榜单'
                          : isRegionTab(activeTab)
                            ? '地区语种'
                            : '光影音乐馆'}
                </div>
                <h1 className="text-xl sm:text-2xl font-bold text-content truncate">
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
                    <>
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
                      {!activeQuery && activeTab !== 'favorites' && activeTab !== 'artists' && (
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void loadChart(activeTab, true)}
                          className="btn-ghost whitespace-nowrap shrink-0 rounded-full border border-line/70 px-4 py-2 text-xs font-medium disabled:opacity-40"
                          title="忽略缓存，重新拉取最新数据"
                        >
                          {loading ? '刷新中…' : activeTab === 'radio' ? '同步电台' : '刷新榜单'}
                        </button>
                      )}
                    </>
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
                className="hidden xl:block shrink-0 w-[460px] 2xl:w-[500px] h-[96px]"
              />
            </div>
          </section>

          {/* 免费可商用背景音乐与短视频音效分类切换 */}
          {activeTab === 'materials' && (
            <section className="rounded-2xl border border-line/70 bg-card/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl bg-chip p-0.5 border border-line/60 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveQuery('');
                      setMaterialKind('bgm');
                      setMaterialCatId(BGM_CATEGORIES[0].id);
                    }}
                    className={cn(
                      'px-3.5 py-1.5 rounded-lg transition-colors font-medium',
                      materialKind === 'bgm' ? 'bg-accent text-on-accent shadow-sm' : 'text-muted hover:text-content'
                    )}
                  >
                    背景音乐 (BGM)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveQuery('');
                      setMaterialKind('sfx');
                      setMaterialCatId(SFX_CATEGORIES[0].id);
                    }}
                    className={cn(
                      'px-3.5 py-1.5 rounded-lg transition-colors font-medium',
                      materialKind === 'sfx' ? 'bg-accent text-on-accent shadow-sm' : 'text-muted hover:text-content'
                    )}
                  >
                    短视频音效 (SFX)
                  </button>
                </div>

                <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                  ✓ 免费可商用 · 免署名（Mixkit Free License）
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(materialKind === 'bgm' ? BGM_CATEGORIES : SFX_CATEGORIES).map((cat) => {
                  const active = !activeQuery && materialCatId === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setActiveQuery('');
                        setMaterialCatId(cat.id);
                      }}
                      className={cn(
                        'px-3 py-1.5 rounded-full text-xs font-medium transition-colors',
                        active
                          ? 'bg-accent text-on-accent shadow-sm'
                          : 'bg-chip text-muted hover:text-content hover:bg-hover'
                      )}
                      title={cat.desc}
                    >
                      {cat.label}
                    </button>
                  );
                })}
              </div>

              {activeQuery && materialTranslated && (
                <p className="text-xs text-faint">
                  已自动将中文关键词「{activeQuery}」映射为 <code className="text-accent">{materialTranslated}</code> 进行检索 · 点击任意条目即可试听或下载 MP3
                </p>
              )}
            </section>
          )}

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
                        <p className="text-xs text-faint truncate mt-0.5">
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
                {featuredTop.map((t, idx) => {
                  const key = trackKey(t);
                  const isCurrent = currentTrack && trackKey(currentTrack) === key;
                  return (
                    <div
                      key={key}
                      onClick={() => playTrack(t, tracks, idx)}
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
                      <p className="text-xs text-faint truncate mt-0.5">{t.artist}</p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 播客节目选择器与自定义 RSS 订阅 */}
          {activeTab === 'podcast' && !activeQuery && (
            <section className="rounded-2xl border border-line/70 bg-surface-raised/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {allPodcastFeeds.map((feed) => {
                  const active = activePodcastId === feed.id;
                  const isCustom = customPodcastFeeds.some((c) => c.id === feed.id);
                  return (
                    <div key={feed.id} className="inline-flex items-center">
                      <button
                        type="button"
                        onClick={() => setActivePodcastId(feed.id)}
                        className={cn(
                          'px-3 py-1.5 text-xs font-medium transition-colors',
                          isCustom ? 'rounded-l-xl' : 'rounded-xl',
                          active ? 'bg-accent text-on-accent font-semibold' : 'bg-chip text-muted hover:text-content'
                        )}
                      >
                        {feed.name}
                        <span className="ml-1.5 opacity-70 text-[11px]">{feed.category}</span>
                      </button>
                      {isCustom && (
                        <button
                          type="button"
                          onClick={() => {
                            removePodcastFeed(feed.id);
                            if (activePodcastId === feed.id) setActivePodcastId(DEFAULT_PODCAST_FEEDS[0].id);
                          }}
                          className="px-2 py-1.5 rounded-r-xl bg-chip text-faint hover:text-danger text-xs border-l border-line/50"
                          title="移除自定义播客"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const u = podcastUrlDraft.trim();
                  if (!/^https?:\/\//i.test(u)) {
                    toast('请输入以 http:// 或 https:// 开头的播客 RSS 链接', 'error');
                    return;
                  }
                  try {
                    const res = await fetch(`/api/music/podcast?url=${encodeURIComponent(u)}`);
                    const data = (await res.json()) as { title?: string; tracks?: MusicTrack[]; error?: string };
                    if (!res.ok) throw new Error(data.error || 'RSS 解析失败');
                    const id = `custom_${Date.now()}`;
                    addPodcastFeed({
                      id,
                      name: data.title || '自定义播客',
                      url: u,
                      category: '自定义',
                    });
                    setActivePodcastId(id);
                    setPodcastUrlDraft('');
                    toast(`已订阅播客「${data.title || '自定义播客'}」`, 'success');
                  } catch (err) {
                    toast(err instanceof Error ? err.message : '播客 RSS 解析失败', 'error');
                  }
                }}
                className="flex flex-wrap items-center gap-2"
              >
                <input
                  type="url"
                  value={podcastUrlDraft}
                  onChange={(e) => setPodcastUrlDraft(e.target.value)}
                  placeholder="粘贴任意公开播客 RSS 地址（如小宇宙/Fireside/Apple Podcast RSS）..."
                  className="input h-8 flex-1 min-w-[220px] text-xs"
                />
                <button type="submit" className="btn-primary btn-sm text-xs px-3.5">
                  订阅 RSS
                </button>
              </form>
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
                      onMouseEnter={() => {
                        void fetch(`/api/music/mv?id=${encodeURIComponent(mv.id)}`).catch(() => {});
                      }}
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
                          <span className="absolute top-2 right-2 text-[11px] px-2 py-0.5 rounded-full bg-black/55 text-white/90 backdrop-blur tabular-nums">
                            ▶ {formatPlayCount(mv.playCount)}
                          </span>
                        )}
                        {mv.durationMs > 0 && (
                          <span className="absolute bottom-2 right-2 text-[11px] px-1.5 py-0.5 rounded bg-black/65 text-white/90 tabular-nums">
                            {formatMvDuration(mv.durationMs)}
                          </span>
                        )}
                        <span className="absolute bottom-2 left-2 text-[11px] px-1.5 py-0.5 rounded bg-accent/85 text-on-accent font-medium">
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
                          {mv.briefDesc && <span className="truncate text-xs opacity-75">{mv.briefDesc}</span>}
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
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={cycleSpectrumStyle}
                  className={cn(
                    'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors',
                    spectrumStyle !== 'off'
                      ? 'bg-accent/12 border-accent/40 text-accent hover:bg-accent/20'
                      : 'bg-chip border-line text-muted hover:text-content'
                  )}
                  title="点击切换音乐动效（暖金波浪 / 暖金音柱 / 彩虹音柱 / 经典音响 / 关闭）"
                >
                  <span>动效 · {spectrumLabel}</span>
                </button>
                <span className="text-xs text-faint tabular-nums">{tracks.length} 首</span>
              </div>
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
                      onClick={() => playTrack(t, tracks, idx)}
                      className={cn(
                        'relative overflow-hidden group flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors',
                        isCurrent ? 'bg-accent/10' : 'hover:bg-hover/60'
                      )}
                    >
                      {isCurrent && (
                        <div className="absolute inset-x-0 bottom-0 h-full pointer-events-none overflow-hidden opacity-25 dark:opacity-30">
                          <MusicSpectrum playing={playing} bars={56} />
                        </div>
                      )}
                      <div className="relative z-10 w-6 text-center shrink-0 text-xs tabular-nums">
                        {isCurrent ? (
                          <span className="text-accent font-bold">{playing ? '▶' : '❚❚'}</span>
                        ) : (
                          <span className="text-faint group-hover:text-accent">{idx + 1}</span>
                        )}
                      </div>

                      <div className="relative z-10 w-10 h-10 rounded-lg bg-chip overflow-hidden shrink-0 border border-line/40">
                        <MusicCoverImg src={buildCoverProxy(t)} alt={t.name} className="w-full h-full object-cover" />
                      </div>

                      <div className="relative z-10 min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={cn(
                              'text-sm font-medium truncate',
                              isCurrent ? 'text-accent' : 'text-content group-hover:text-accent'
                            )}
                          >
                            {t.name}
                          </span>
                          {activeTab === 'materials' ? (
                            <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400">
                              免费商用
                            </span>
                          ) : activeQuery ? (
                            <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-chip text-faint">
                              {MUSIC_PLATFORM_LABELS[t.source]}
                            </span>
                          ) : null}
                          {t.isVip && activeLxScript && (
                            <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400">
                              洛雪无损
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-faint mt-0.5 flex items-center gap-1 min-w-0">
                          {!t.isRadio ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openArtist(t.artist);
                              }}
                              className="hover:text-accent hover:underline truncate min-w-0"
                              title={`查看 ${t.artist} 的专辑与热门单曲`}
                            >
                              {t.artist}
                            </button>
                          ) : (
                            <span className="truncate min-w-0">{t.artist}</span>
                          )}
                          {t.album && <span className="truncate min-w-0">· {t.album}</span>}
                        </div>
                      </div>

                      <div
                        className="relative z-10 shrink-0 flex items-center gap-1"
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
          className="fixed top-0 right-0 bottom-0 left-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3 sm:p-6 overscroll-contain"
          onClick={minimizeMvToFloating}
        >
          <div
            ref={mvPanelRef}
            role="dialog"
            aria-modal="true"
            aria-label={`正在播放 MV：${activeMv.name}`}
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
