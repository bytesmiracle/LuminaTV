import type HlsType from 'hls.js';
import { stripAdGroups } from './m3u8';
import { buildSegmentCacheKey, readCachedSegment, touchMeta } from './video-cache';

/**
 * 判断当前前端是否运行在「本机环回地址」或 Android 独立端内嵌本地服务上：
 * - 服务器本机（localhost / 127.0.0.1 / ::1）及 Android 独立端默认直接请求源地址，
 *   自然走宿主系统的代理软件策略；仅直连失败（CORS/防盗链等）时自动回退服务端代理。
 * - 局域网其他设备（手机/平板/电视通过内网 IP 访问桌面服务）默认经服务端代理拉流，
 *   省去移动设备未开 VPN/代理导致的无法访问问题；代理失败时同样支持回退直连。
 */
export function isLocalPlaybackHost(hostnameOverride?: string): boolean {
  if (process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1') return true;
  const host = (
    hostnameOverride ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  )
    .trim()
    .toLowerCase();
  if (!host) return true;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function shouldDefaultProxyPlayback(hostnameOverride?: string): boolean {
  return !isLocalPlaybackHost(hostnameOverride);
}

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
  if (url.startsWith('/api/music/mv') || url.startsWith('/api/recap/stream')) return true;
  if (/[?&]native=1(?:&|$)/.test(url)) return true;
  const real = unwrapProxyTargetUrl(url);
  const pathPart = real.split(/[?#]/, 1)[0];
  return /\.(mp4|m4v|mov|webm|ogv|ogg|mkv)(?:$)/i.test(pathPart);
}

/**
 * 为指定媒体地址构造同源服务端代理 URL；
 * 直链单文件（mp4/mov/webm 等）附带 `&accel=1` 启用服务端 4 线程 Range 加速。
 */
export function buildAccelProxyUrl(rawUrl: string): string {
  if (!rawUrl || rawUrl.startsWith('/api/')) return rawUrl;
  return `/api/proxy?url=${encodeURIComponent(rawUrl)}${isNativeDirectMediaUrl(rawUrl) ? '&accel=1' : ''}`;
}

export function resolvePlayableMediaUrl(
  rawUrl: string,
  forceProxy = false,
  hostnameOverride?: string
): {
  url: string;
  proxied: boolean;
} {
  if (!rawUrl || rawUrl.startsWith('/api/')) {
    return { url: rawUrl, proxied: rawUrl.startsWith('/api/') };
  }
  if (forceProxy || shouldDefaultProxyPlayback(hostnameOverride)) {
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
