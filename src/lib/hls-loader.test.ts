import { afterEach, describe, expect, it } from 'vitest';
import {
  isLocalPlaybackHost,
  resolvePlayableMediaUrl,
  shouldDefaultProxyPlayback,
} from './hls-loader';

describe('playback direct vs LAN proxy routing', () => {
  const prevAndroid = process.env.NEXT_PUBLIC_ANDROID_EXPORT;

  afterEach(() => {
    if (prevAndroid === undefined) delete process.env.NEXT_PUBLIC_ANDROID_EXPORT;
    else process.env.NEXT_PUBLIC_ANDROID_EXPORT = prevAndroid;
  });

  it('treats loopback hostnames as local direct playback', () => {
    delete process.env.NEXT_PUBLIC_ANDROID_EXPORT;
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) {
      expect(isLocalPlaybackHost(host)).toBe(true);
      expect(shouldDefaultProxyPlayback(host)).toBe(false);
    }
  });

  it('treats LAN IPv4 / non-loopback hosts as server-proxied by default', () => {
    delete process.env.NEXT_PUBLIC_ANDROID_EXPORT;
    for (const host of ['192.168.31.121', '10.0.0.8', '172.16.1.20', 'luminatv.local']) {
      expect(isLocalPlaybackHost(host)).toBe(false);
      expect(shouldDefaultProxyPlayback(host)).toBe(true);
    }
  });

  it('routes localhost to direct URLs and LAN hosts to /api/proxy by default', () => {
    delete process.env.NEXT_PUBLIC_ANDROID_EXPORT;
    const m3u8 = 'https://cdn.example.com/live/index.m3u8';
    const mp4 = 'https://cdn.example.com/vod/movie.mp4';

    expect(resolvePlayableMediaUrl(m3u8, false, '127.0.0.1')).toEqual({
      url: m3u8,
      proxied: false,
    });
    expect(resolvePlayableMediaUrl(mp4, false, '127.0.0.1')).toEqual({
      url: mp4,
      proxied: false,
    });

    expect(resolvePlayableMediaUrl(m3u8, false, '192.168.31.121')).toEqual({
      url: `/api/proxy?url=${encodeURIComponent(m3u8)}`,
      proxied: true,
    });
    expect(resolvePlayableMediaUrl(mp4, false, '192.168.31.121')).toEqual({
      url: `/api/proxy?url=${encodeURIComponent(mp4)}&accel=1`,
      proxied: true,
    });
  });

  it('always keeps Android embedded server playback direct unless forced', () => {
    process.env.NEXT_PUBLIC_ANDROID_EXPORT = '1';
    expect(isLocalPlaybackHost('192.168.1.5')).toBe(true);
    expect(resolvePlayableMediaUrl('https://cdn.example.com/a.m3u8', false, '192.168.1.5')).toEqual({
      url: 'https://cdn.example.com/a.m3u8',
      proxied: false,
    });
  });
});
