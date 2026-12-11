import type HlsType from 'hls.js';
import { stripAdGroups } from './m3u8';
import { buildSegmentCacheKey, loadCacheSettings, readCachedSegment, touchMeta } from './video-cache';

/** 从 `/api/proxy?url=...` 或 `/api/live/stream?url=...` 中还原真实上游 URL */
export function unwrapProxyTargetUrl(url: string): string {
  if (!url.startsWith('/api/proxy') && !url.startsWith('/api/live/stream')) return url;
  try {
    const parsed = new URL(url, 'http://localhost');
    return parsed.searchParams.get('url') || url;
  } catch {
    return url;
  }
}

/**
 * 判断是否单文件直链音视频（mp4/webm/mov/mkv 等），含经 `/api/proxy?url=...` 封装后的地址；
 * 这类文件交给原生 `<video>` 播放，不送入 hls.js。
 */
export function isNativeDirectMediaUrl(url: string): boolean {
  if (url.startsWith('/api/music/mv')) return true;
  const real = unwrapProxyTargetUrl(url);
  const pathPart = real.split(/[?#]/, 1)[0];
  return /\.(mp4|m4v|mov|webm|ogv|ogg|mkv)(?:$)/i.test(pathPart);
}

/**
 * 为播放链路决定起播 URL：
 * - 开启「经服务器中转」或当前在本地桌面/Node 服务端（非 Android 纯静态导出）播直链 mp4/mov/webm 时，
 *   经 `/api/proxy?url=...&accel=1` 自动启用服务端 4 线程 HTTP Range 分块预拉取；
 * - 远端局域网客户机在 proxyPlayback 关闭时仍优先直连，避免占用主机上传带宽。
 */
export function buildAccelProxyUrl(rawUrl: string): string {
  if (!rawUrl || rawUrl.startsWith('/api/')) return rawUrl;
  return `/api/proxy?url=${encodeURIComponent(rawUrl)}${isNativeDirectMediaUrl(rawUrl) ? '&accel=1' : ''}`;
}

export function resolvePlayableMediaUrl(rawUrl: string, proxyPlayback: boolean): {
  url: string;
  proxied: boolean;
} {
  if (!rawUrl || rawUrl.startsWith('/api/')) {
    return { url: rawUrl, proxied: rawUrl.startsWith('/api/') };
  }
  if (proxyPlayback) {
    return { url: buildAccelProxyUrl(rawUrl), proxied: true };
  }
  const isLocalNodeDesktop =
    typeof window !== 'undefined' &&
    process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' &&
    (window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === '::1' ||
      window.location.hostname === '[::1]');
  if (isLocalNodeDesktop && isNativeDirectMediaUrl(rawUrl) && loadCacheSettings().enabled) {
    return { url: buildAccelProxyUrl(rawUrl), proxied: true };
  }
  return { url: rawUrl, proxied: false };
}

/**
 * hls.js loader 工厂：在同一个 loader 里组合「广告过滤」与「片段缓存命中」。
 *
 * - manifest / level：走基类网络加载；blockAd 开启时在 onSuccess 里剔除
 *   片头插入的广告段（整段移除，保留 DISCONTINUITY 时间轴标记）；
 * - fragment：cache-first——本地缓存命中直接合成响应（不回源），未命中走基类。
 *   BYTERANGE 分片（原文件切片）不缓存、直接回源。
 *
 * 关键细节：缓存命中时用预取阶段记录的**真实耗时**（costMs）合成 hls.js 的
 * loader stats——如果让加载时长为 0，ABR 会把它当成无限带宽，错误地拉高码率。
 *
 * hls.js 对每次请求都会 new 一个 loader 实例，因此实例上的 destroyed 标记
 * 生命周期安全（abort/destroy 后不再回调，防孤儿 onSuccess）。
 */
interface LoaderOptions {
  blockAd?: boolean;
  /** 缓存命中探针（设置面板展示命中率用），可缺省 */
  onProbe?: (hit: boolean) => void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type HlsLoaderCtor = new (config: any) => any;

export function createHlsLoader(
  HlsCtor: typeof HlsType,
  options: LoaderOptions = {}
): HlsLoaderCtor {
  const { blockAd = false, onProbe } = options;

  return class CacheFirstHlsLoader extends (HlsCtor.DefaultConfig.loader as HlsLoaderCtor) {
    private destroyed = false;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(config: any) {
      super(config);
      const load = this.load.bind(this);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.load = (context: any, config: any, callbacks: any) => {
        const isPlaylist = context.type === 'manifest' || context.type === 'level';

        // —— 播放列表：网络加载 + 可选广告过滤 ——
        if (isPlaylist) {
           
          if (blockAd) {
             
            const onSuccess = callbacks.onSuccess;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            callbacks.onSuccess = function (response: any, stats: any, ctx: any, networkDetails: any) {
              if (response.data && typeof response.data === 'string') {
                response.data = stripAdGroups(response.data);
              }
              onSuccess(response, stats, ctx, networkDetails);
            };
          }
          load(context, config, callbacks);
          return;
        }

        // —— BYTERANGE 分片：整文件切片，无法独立缓存，直接回源 ——
        if (context.rangeStart || context.rangeEnd) {
          load(context, config, callbacks);
          return;
        }

        // —— 片段：cache-first ——
        const key = buildSegmentCacheKey(context.url);
        readCachedSegment(key).then((hit) => {
          if (this.destroyed) return;
          if (hit) {
            void touchMeta(key);
            onProbe?.(true);
            const now = performance.now();
            Object.assign(this.stats, {
              loading: { start: now - hit.costMs, first: now - hit.costMs + 1, end: now },
              total: hit.data.byteLength,
              loaded: hit.data.byteLength,
            });
            callbacks.onSuccess({ url: context.url, data: hit.data }, this.stats, context, undefined);
            return;
          }
          onProbe?.(false);
           
          const onSuccess = callbacks.onSuccess;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          callbacks.onSuccess = (response: any, stats: any, ctx: any, networkDetails: any) => {
            if (!this.destroyed) onSuccess(response, stats, ctx, networkDetails);
          };
          load(context, config, callbacks);
        });
      };
    }

    abort(): void {
      this.destroyed = true;
      super.abort();
    }

    destroy(): void {
      this.destroyed = true;
      super.destroy?.();
    }
  };
}
