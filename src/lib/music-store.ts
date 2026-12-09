'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LrcLine, MusicTrack } from './music-providers';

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
  lyricsOpen: boolean;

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
  setLyricsOpen: (open: boolean) => void;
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
      lyricsOpen: false,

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
      setLyricsOpen: (lyricsOpen) => set({ lyricsOpen }),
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
      }),
    }
  )
);
