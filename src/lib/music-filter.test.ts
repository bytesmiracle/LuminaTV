import { afterEach, describe, expect, it, vi } from 'vitest';
import { filterOutTrialTracks, isKnownTrialAudioUrl, isTrialFee } from './music-filter';
import type { MusicTrack } from './music-providers';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('music-filter 30秒试听曲目过滤', () => {
  it('识别网易云 VIP 试听目录与 Apple 试听链接', () => {
    expect(isKnownTrialAudioUrl('https://m802.music.126.net/abc/jd-musicrep-ts/fd00/foo.mp3')).toBe(true);
    expect(isKnownTrialAudioUrl('https://audio-ssl.itunes.apple.com/itunes-assets/foo.m4a')).toBe(true);
    expect(isKnownTrialAudioUrl('https://m7.music.126.net/2026/full/abc.mp3')).toBe(false);

    expect(isTrialFee(1)).toBe(true);
    expect(isTrialFee(4)).toBe(true);
    expect(isTrialFee(0)).toBe(false);
    expect(isTrialFee(8)).toBe(false);
  });

  it('批量过滤热歌榜中 fee=1/4 仅30秒试听曲目，保留免费全曲', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            songs: [
              { id: 287398, fee: 1, duration: 320400 },
              { id: 999001, fee: 8, duration: 245000 },
              { id: 999002, fee: 0, duration: 210000 },
            ],
          }),
          { status: 200 }
        )
      )
    );

    const input: MusicTrack[] = [
      { id: '287398', name: '我不难过', artist: '孙燕姿', album: '', source: 'netease', playUrl: 'https://api.injahow.cn/meting/?id=287398' },
      { id: '999001', name: '海屿你', artist: '马也', album: '', source: 'netease', playUrl: 'https://api.injahow.cn/meting/?id=999001' },
      { id: '999002', name: '于是', artist: '郑润泽', album: '', source: 'netease', playUrl: 'https://api.injahow.cn/meting/?id=999002' },
      { id: '333', name: '试听残片', artist: '某歌手', album: '', source: 'netease', playUrl: 'https://mzstatic.com/preview.m4a' },
    ];

    const out = await filterOutTrialTracks(input);
    expect(out.map((t) => t.name)).toEqual(['海屿你', '于是']);
  });
});
