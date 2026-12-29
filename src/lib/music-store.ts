'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LrcLine, LxSourceScript, MusicTrack } from './music-providers';
import type { PodcastFeedItem } from './podcast';

export type MusicQuality = '128' | '320' | '999';
export type MusicPlayMode = 'list' | 'single' | 'shuffle';

interface MusicState {
  queue: MusicTrack[];
  currentIndex: number;
  currentTrack: MusicTrack | null;
  playing: boolean;
  loading: boolean;
  resolvedUrl: string;
  resolvedCover: string;
  resolvedBr: string;
  lyrics: LrcLine[];
  currentTime: number;
  duration: number;
  volume: number;
  quality: MusicQuality;
  playMode: MusicPlayMode;
  favorites: MusicTrack[];
  customMusicApi: string;
  lxScripts: LxSourceScript[];
  activeLxScriptId: string;
  lxPriority: boolean;
  lyricsOpen: boolean;
  compactMode: boolean;
  customPodcastFeeds: PodcastFeedItem[];

  playTrack: (track: MusicTrack, nextQueue?: MusicTrack[], forcedIndex?: number) => void;
  setPlaying: (playing: boolean) => void;
  setLoading: (loading: boolean) => void;
  setResolved: (payload: { url: string; cover?: string; br?: string; lyrics?: LrcLine[] }) => void;
  setTime: (currentTime: number, duration?: number) => void;
  setVolume: (volume: number) => void;
  setQuality: (quality: MusicQuality) => void;
  cyclePlayMode: () => void;
  playNext: () => void;
  playPrev: () => void;
  toggleFavorite: (track: MusicTrack) => void;
  setCustomMusicApi: (url: string) => void;
  addLxScript: (script: LxSourceScript, activate?: boolean) => void;
  removeLxScript: (id: string) => void;
  setActiveLxScript: (id: string) => void;
  setLxPriority: (priority: boolean) => void;
  updateLxScriptSources: (id: string, supportedSources: string[]) => void;
  setLyricsOpen: (open: boolean) => void;
  setCompactMode: (compact: boolean) => void;
  addPodcastFeed: (feed: PodcastFeedItem) => void;
  removePodcastFeed: (id: string) => void;
  stopAndClose: () => void;
}

const trackKey = (t: MusicTrack) => `${t.source}:${t.id}`;

export const useMusicStore = create<MusicState>()(
  persist(
    (set, get) => ({
      queue: [],
      currentIndex: -1,
      currentTrack: null,
      playing: false,
      loading: false,
      resolvedUrl: '',
      resolvedCover: '',
      resolvedBr: '',
      lyrics: [],
      currentTime: 0,
      duration: 0,
      volume: 0.85,
      quality: '320',
      playMode: 'list',
      favorites: [],
      customMusicApi: '',
      lxScripts: [],
      activeLxScriptId: '',
      lxPriority: true,
      lyricsOpen: false,
      compactMode: false,
      customPodcastFeeds: [],

      playTrack: (track, nextQueue, forcedIndex) => {
        const queue = nextQueue && nextQueue.length > 0 ? nextQueue : get().queue;
        const idx =
          typeof forcedIndex === 'number' && forcedIndex >= 0 && forcedIndex < queue.length
            ? forcedIndex
            : queue.findIndex((t) => trackKey(t) === trackKey(track));
        const finalQueue = idx >= 0 ? queue : [track, ...queue];
        const finalIdx = idx >= 0 ? idx : 0;
        set({
          queue: finalQueue,
          currentIndex: finalIdx,
          currentTrack: track,
          playing: true,
          loading: !track.directUrl,
          resolvedUrl: track.directUrl || '',
          resolvedCover: track.coverUrl || '',
          resolvedBr: track.isRadio ? 'LIVE' : '',
          lyrics: [],
          currentTime: 0,
          duration: 0,
        });
      },

      setPlaying: (playing) => set({ playing }),
      setLoading: (loading) => set({ loading }),
      setResolved: ({ url, cover, br, lyrics }) =>
        set((s) => ({
          resolvedUrl: url,
          resolvedCover: cover || s.resolvedCover,
          resolvedBr: br || s.resolvedBr,
          lyrics: lyrics ?? s.lyrics,
          loading: false,
        })),
      setTime: (currentTime, duration) =>
        set((s) => ({
          currentTime,
          duration: duration !== undefined && Number.isFinite(duration) ? duration : s.duration,
        })),
      setVolume: (volume) => set({ volume: Math.min(1, Math.max(0, volume)) }),
      setQuality: (quality) => set({ quality }),
      cyclePlayMode: () =>
        set((s) => ({
          playMode: s.playMode === 'list' ? 'single' : s.playMode === 'single' ? 'shuffle' : 'list',
        })),

      playNext: () => {
        const { queue, currentIndex, playMode } = get();
        if (queue.length === 0) return;
        let nextIdx = currentIndex + 1;
        if (playMode === 'shuffle' && queue.length > 1) {
          do {
            nextIdx = Math.floor(Math.random() * queue.length);
          } while (nextIdx === currentIndex);
        } else if (nextIdx >= queue.length) {
          nextIdx = 0;
        }
        const track = queue[nextIdx];
        if (track) get().playTrack(track, queue, nextIdx);
      },

      playPrev: () => {
        const { queue, currentIndex } = get();
        if (queue.length === 0) return;
        const prevIdx = currentIndex <= 0 ? queue.length - 1 : currentIndex - 1;
        const track = queue[prevIdx];
        if (track) get().playTrack(track, queue, prevIdx);
      },

      toggleFavorite: (track) =>
        set((s) => {
          const k = trackKey(track);
          const exists = s.favorites.some((f) => trackKey(f) === k);
          return {
            favorites: exists ? s.favorites.filter((f) => trackKey(f) !== k) : [track, ...s.favorites].slice(0, 300),
          };
        }),

      setCustomMusicApi: (url) => set({ customMusicApi: url.trim() }),
      addLxScript: (script, activate = true) =>
        set((s) => {
          const existingIdx = s.lxScripts.findIndex(
            (x) => x.id === script.id || (script.sourceUrl && x.sourceUrl === script.sourceUrl)
          );
          const next = [...s.lxScripts];
          const finalScript =
            existingIdx >= 0 ? { ...script, id: next[existingIdx].id } : script;
          if (existingIdx >= 0) next[existingIdx] = finalScript;
          else next.unshift(finalScript);
          return {
            lxScripts: next.slice(0, 12),
            activeLxScriptId: activate ? finalScript.id : s.activeLxScriptId,
          };
        }),
      removeLxScript: (id) =>
        set((s) => {
          const next = s.lxScripts.filter((x) => x.id !== id);
          return {
            lxScripts: next,
            activeLxScriptId: s.activeLxScriptId === id ? '' : s.activeLxScriptId,
          };
        }),
      setActiveLxScript: (id) => set({ activeLxScriptId: id }),
      setLxPriority: (lxPriority) => set({ lxPriority }),
      updateLxScriptSources: (id, supportedSources) =>
        set((s) => ({
          lxScripts: s.lxScripts.map((x) =>
            x.id === id ? { ...x, supportedSources } : x
          ),
        })),
      setLyricsOpen: (lyricsOpen) => set({ lyricsOpen }),
      setCompactMode: (compactMode) =>
        set((s) => ({
          compactMode,
          lyricsOpen: compactMode ? false : s.lyricsOpen,
        })),
      addPodcastFeed: (feed) =>
        set((s) => {
          const exists = s.customPodcastFeeds.some((x) => x.url === feed.url);
          if (exists) return s;
          return { customPodcastFeeds: [feed, ...s.customPodcastFeeds] };
        }),
      removePodcastFeed: (id) =>
        set((s) => ({
          customPodcastFeeds: s.customPodcastFeeds.filter((x) => x.id !== id),
        })),
      stopAndClose: () =>
        set({
          currentTrack: null,
          playing: false,
          loading: false,
          resolvedUrl: '',
          lyrics: [],
          lyricsOpen: false,
          currentTime: 0,
          duration: 0,
        }),
    }),
    {
      name: 'lumina-music-v1',
      partialize: (s) => ({
        volume: s.volume,
        quality: s.quality,
        playMode: s.playMode,
        favorites: s.favorites,
        customMusicApi: s.customMusicApi,
        lxScripts: s.lxScripts,
        activeLxScriptId: s.activeLxScriptId,
        lxPriority: s.lxPriority,
        compactMode: s.compactMode,
        customPodcastFeeds: s.customPodcastFeeds,
      }),
    }
  )
);
