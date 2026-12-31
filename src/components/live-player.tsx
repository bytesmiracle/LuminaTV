'use client';

import { useEffect, useRef, useState } from 'react';
import Artplayer from 'artplayer';
import Hls, { type HlsConfig } from 'hls.js';
import { Spinner } from './states';
import { prefersTouchPointer } from '@/lib/touch-pointer';
import { ART_DEFAULT_CONTROL_HIDE_MS, TOUCH_CONTROL_HIDE_MS } from '@/lib/control-hide';
import { attachVolumeBoost, type VolumeBoostHandle } from '@/lib/volume-boost';
import { shouldDefaultProxyPlayback } from '@/lib/hls-loader';
import { useAppStore } from '@/lib/store';

/**
 * 直播播放器：与点播 player-shell 完全独立。
 * - 引擎分发：.m3u8 → hls.js（直播参数）；.flv → mpegts.js（动态加载，按需 ~150KB）；
 *   mp4/webm 等原生容器 → <video> 直接播放；
 * - 无扩展名的地址（如 /channel/xxx?token=...）默认按 HLS 处理，
 *   HLS 直连与代理均失败后**回退原生播放**一次（覆盖"内容是 MP4 却无 .m3u8 后缀"的源）；
 * - 每级直连失败自动切换到 /api/live/stream 代理通道重试一次；
 * - 直播态 UI：无进度条、无倍速、无截图、无连播。
 */

/** 代理地址前缀（新旧形式 /api/live/stream/… 与 /api/live/stream?url=… 的共同前缀，用于防二次代理） */
const STREAM_PROXY_PREFIX = '/api/live/stream';
/** 代理地址（查询串形式：路径里的 %2F 会被 EdgeOne 等网关归一化，查询串不受影响） */
const STREAM_PROXY_BASE = '/api/live/stream?url=';

export function isFlvUrl(url: string): boolean {
  return /\.flv(\?|$)/i.test(url);
}

/** 常见 HTTP-MPEGTS 裸流特征（/rtp/、/udp/、.ts 直链，排除 .m3u8） */
export function isMpegTsUrl(url: string): boolean {
  if (/\.m3u8(\?|$)/i.test(url)) return false;
  return /\/(?:rtp|udp)\/|\.ts(\?|$)/i.test(url);
}

/** 浏览器原生可播的直链容器（非 HLS/FLV/MPEG-TS） */
const NATIVE_MEDIA_RE = /\.(mp4|m4v|webm|ogv|ogg|mov)(\?|$)/i;

type Engine = 'hls' | 'flv' | 'mpegts' | 'native';

function engineOf(url: string): Engine {
  if (isFlvUrl(url)) return 'flv';
  if (isMpegTsUrl(url)) return 'mpegts';
  if (NATIVE_MEDIA_RE.test(url)) return 'native';
  return 'hls';
}

function stripUrlRemark(raw: string): string {
  const idx = raw.indexOf('$');
  return idx > 0 ? raw.slice(0, idx).trim() : raw;
}

function toAbsoluteUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${path}`;
  }
  return path;
}

function proxyUrl(url: string): string {
  return STREAM_PROXY_BASE + encodeURIComponent(stripUrlRemark(url));
}

function transcodeUrl(url: string, mode: 'audio' | 'full'): string {
  return `/api/live/transcode?url=${encodeURIComponent(stripUrlRemark(url))}&mode=${mode}`;
}

interface LivePlayerProps {
  /** 上游直播流地址（直连优先，失败自动走代理） */
  url: string;
  title: string;
  /** 上一台/下一台：传入时注册为播放器控制条按钮（全屏内也可操作） */
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  /** 音量放大（Web Audio 增益链）：默认关闭，关闭时完全不接入音频链路 */
  volumeBoost: boolean;
}

export function LivePlayer({ url, title, onPrevChannel, onNextChannel, volumeBoost }: LivePlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const artRef = useRef<any>(null);
  const hlsRef = useRef<Hls | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mpegtsRef = useRef<any>(null);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [loading, setLoading] = useState(true);
  const [ffmpegInstalled, setFfmpegInstalled] = useState<boolean | null>(null);
  const ffmpegInstalledRef = useRef<boolean | null>(null);
  ffmpegInstalledRef.current = ffmpegInstalled;
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1') return;
    let cancelled = false;
    fetch('/api/live/transcode?status=1')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { installed?: boolean } | null) => {
        if (!cancelled && d && typeof d.installed === 'boolean') setFfmpegInstalled(d.installed);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  // 手动重试计数：变化时重建整个播放器实例（比 location.reload() 轻得多）
  const [retryNonce, setRetryNonce] = useState(0);
  // 起播前的品牌占位图（与点播 player-shell 共用 /player-poster.png），实际开始播放后隐藏
  const [showPoster, setShowPoster] = useState(true);
  // 换台 OSD：切台后短暂显示频道名（键盘换台/控制条换台时的视觉反馈，全屏内同样可见）
  const [osdTitle, setOsdTitle] = useState('');
  const osdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 音量放大句柄（换台销毁播放器时释放）；用 ref 才能在设置变化时被另一个 effect 操作 */
  const volumeBoostRef = useRef<VolumeBoostHandle | null>(null);
  // 创建实例的 effect 不依赖 volumeBoost（换台才重建），起播回调靠这个 ref 读最新设置
  const volumeBoostSettingRef = useRef(volumeBoost);
  volumeBoostSettingRef.current = volumeBoost;

  // url 变化即换台：显示频道名 2.5s
  useEffect(() => {
    if (!url) return;
    setOsdTitle(title);
    if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    osdTimerRef.current = setTimeout(() => setOsdTitle(''), 2500);
    return () => {
      if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    };
  }, [url, title]);

  const showHint = (text: string) => {
    setHint(text);
    if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    hintTimerRef.current = setTimeout(() => setHint(''), 2500);
  };

  useEffect(() => {
    if (!containerRef.current || !url) return;
    setError('');
    setLoading(true);
    setShowPoster(true);

    let playbackStarted = false;
    let disposed = false;
    let destroyed = false;
    /** 原生播放注册的 error 监听清理函数（切台/销毁时调用） */
    let nativeCleanup: (() => void) | null = null;
    let nativeFallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupEngines = () => {
      if (nativeFallbackTimer) {
        clearTimeout(nativeFallbackTimer);
        nativeFallbackTimer = null;
      }
      hlsRef.current?.destroy();
      hlsRef.current = null;
      if (mpegtsRef.current) {
        try { mpegtsRef.current.pause(); } catch { /* 忽略 */ }
        try { mpegtsRef.current.destroy(); } catch { /* 忽略 */ }
        mpegtsRef.current = null;
      }
      if (nativeCleanup) {
        try { nativeCleanup(); } catch { /* 忽略 */ }
        nativeCleanup = null;
      }
    };

    /**
     * 原生播放：macOS WKWebView / Safari 原生 AVFoundation HLS 硬解（支持 H.265/HEVC/AC-3/MPEG-TS）
     * 及 mp4/webm 直链容器。
     * 直连失败或 5 秒无响应时自动切到 /api/live/stream 服务端代理通道重试。
     */
    const setupNative = (
      video: HTMLVideoElement,
      mediaUrl: string,
      allowProxyFallback: boolean,
      failMessage?: string,
      fallbackToHlsOnFail = false
    ) => {
      cleanupEngines();
      // 彻底清理此前 hls.js 挂载的 blob: MediaSource，防止 AVFoundation 卡在旧状态
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch { /* 忽略 */ }

      let settled = false;
      const tryNext = () => {
        if (settled || disposed || destroyed || playbackStarted) return;
        settled = true;
        cleanupEngines();
        if (allowProxyFallback) {
          if (!mediaUrl.startsWith(STREAM_PROXY_PREFIX)) {
            showHint('直连无响应，改用服务端代理重试...');
            setupNative(video, proxyUrl(url), false, failMessage, fallbackToHlsOnFail);
            return;
          }
          showHint('代理无响应，尝试直连播放...');
          setupNative(video, url, false, failMessage, fallbackToHlsOnFail);
          return;
        }
        if (fallbackToHlsOnFail && Hls.isSupported()) {
          showHint('原生播放失败，尝试 HLS 引擎...');
          setupHls(video, proxyUrl(url), 'proxy', true);
          return;
        }
        setError(failMessage || '该频道暂不可播，请尝试其他频道');
      };

      const onError = () => tryNext();
      const onCanPlay = () => {
        if (nativeFallbackTimer) {
          clearTimeout(nativeFallbackTimer);
          nativeFallbackTimer = null;
        }
        video.play().catch(() => {});
      };
      video.addEventListener('error', onError);
      video.addEventListener('canplay', onCanPlay);
      nativeCleanup = () => {
        video.removeEventListener('error', onError);
        video.removeEventListener('canplay', onCanPlay);
      };

      // AVFoundation 直连某些跨域/需代理 IPTV 源可能长时间挂起而不触发 error，5 秒未起播自动切代理
      if (allowProxyFallback && !mediaUrl.startsWith(STREAM_PROXY_PREFIX)) {
        nativeFallbackTimer = setTimeout(() => {
          if (!playbackStarted && !disposed && !destroyed) tryNext();
        }, 5000);
      }

      video.src = mediaUrl;
      video.load();
      video.play().catch(() => {});
    };

    /** HLS 直播参数：小缓冲、快速追帧；与点播（大缓冲、进度恢复）刻意区分 */
    const setupHls = (
      video: HTMLVideoElement,
      mediaUrl: string,
      stage: 'direct' | 'proxy',
      skipNativeFallback = false,
      allowOppositeFallback = true
    ) => {
      cleanupEngines();
      let liveNetRetryCount = 0;
      let mediaRecoverCount = 0;
      // 若普通 HLS 8 秒仍未出画且本机有 ffmpeg，自动用实时转码抢救一次（覆盖未测活或 PMT 靠后的广电编码流）
      if (stage === 'proxy' && allowOppositeFallback) {
        nativeFallbackTimer = setTimeout(() => {
          if (playbackStarted || disposed || destroyed) return;
          if (ffmpegInstalledRef.current) {
            showHint('起播较慢，切换本地实时转码抢救...');
            void setupMpegts(video, transcodeUrl(url, 'full'), 'flv', false, false);
          }
        }, 8000);
      }
      const hlsConfig: Partial<HlsConfig> = {
        debug: false,
        enableWorker: true,
        startFragPrefetch: true,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 6,
        lowLatencyMode: false,
        backBufferLength: 15,
        maxBufferLength: 12,
        maxMaxBufferLength: 24,
        manifestLoadingTimeOut: 8000,
        manifestLoadingMaxRetry: 2,
        manifestLoadingRetryDelay: 500,
        levelLoadingTimeOut: 8000,
        levelLoadingMaxRetry: 2,
        fragLoadingTimeOut: 15000,
        fragLoadingMaxRetry: 3,
        fragLoadingRetryDelay: 600,
      };
      const hls = new Hls(hlsConfig);
      hlsRef.current = hls;
      hls.loadSource(mediaUrl);
      hls.attachMedia(video);
      const canNativeHls = !skipNativeFallback && Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, manifestData) => {
        // H.265 检测：大量国内 IPTV 源为 HEVC 编码；Safari / macOS WKWebView 原生 AVFoundation 可硬件解码，直接走服务端代理原生硬解
        const videoCodecs = (manifestData.levels || []).map((l) => l.videoCodec || '').join(',');
        if (/hvc1|hev1|hevc/i.test(videoCodecs)) {
          if (canNativeHls) {
            showHint('检测到 H.265 直播流，切换系统原生硬解...');
            setupNative(video, proxyUrl(url), false, '直播流解码失败，请尝试其他频道', false);
            return;
          }
          const support = video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"');
          if (!support) {
            showHint('该频道为 H.265 编码，当前浏览器可能无法解码，建议用 Safari/Edge');
          }
        }
        // 多码率直播流：在控制栏挂载画质切换控件（支持降档省带宽）
        const art = artRef.current;
        if (art?.controls && hls.levels.length > 1) {
          const fmt = (h?: number, br?: number) => {
            const base =
              h && h >= 2100 ? '4K' : h && h >= 1000 ? '1080P' : h && h >= 700 ? '720P' : h && h > 0 ? `${h}P` : '标清';
            return br && br > 0 ? `${base} · ${(br / 1_000_000).toFixed(1)}M` : base;
          };
          const sorted = hls.levels
            .map((lvl, idx) => ({ idx, h: lvl.height || 0, br: lvl.bitrate || 0 }))
            .sort((a, b) => b.h - a.h || b.br - a.br);
          const qOpts = {
            name: 'quality',
            position: 'right' as const,
            index: 10,
            html: '自动',
            tooltip: '切换直播画质',
            selector: [
              { default: true, html: '自动', level: -1 },
              ...sorted.map((it) => ({ default: false, html: fmt(it.h, it.br), level: it.idx })),
            ],
            onSelect: (item: { html: string; level: number }) => {
              hls.currentLevel = item.level;
              showHint(item.level === -1 ? '画质：自动' : `已切换画质：${item.html}`);
              return item.level === -1 ? '自动' : item.html.split(' · ')[0];
            },
          };
          if (art.controls.quality) art.controls.update(qOpts);
          else art.controls.add(qOpts);
        }
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (disposed || destroyed) return;
        const httpCode = data.response?.code;
        const codeHint = httpCode ? `（HTTP ${httpCode}）` : '';
        if (!data.fatal) return;
        // 媒体解码错误：先尝试 hls.js 自愈（含音频解码器切换）；若支持原生 HLS（macOS 客户端 / Safari）则自动走代理切换系统原生硬解
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (canNativeHls) {
            showHint('切换系统原生硬解播放...');
            setupNative(video, proxyUrl(url), false, '直播流解码失败，该频道可能已失效或编码不兼容', false);
            return;
          }
          if (mediaRecoverCount === 0) {
            mediaRecoverCount++;
            hls.recoverMediaError();
            return;
          }
          if (mediaRecoverCount === 1) {
            mediaRecoverCount++;
            hls.swapAudioCodec();
            hls.recoverMediaError();
            return;
          }
          setError('直播流解码失败，可能该频道编码不受当前浏览器支持，请尝试其他频道');
          return;
        }
        if (!playbackStarted) {
          if (
            allowOppositeFallback &&
            (data.details === 'manifestLoadError' || data.type === Hls.ErrorTypes.NETWORK_ERROR)
          ) {
            if (stage === 'direct' && !mediaUrl.startsWith(STREAM_PROXY_PREFIX)) {
              showHint('直连失败，改用代理重试...');
              setupHls(video, proxyUrl(url), 'proxy', skipNativeFallback, false);
              return;
            }
            if (stage === 'proxy' && mediaUrl.startsWith(STREAM_PROXY_PREFIX)) {
              showHint('代理失败，尝试直连重试...');
              setupHls(video, url, 'direct', skipNativeFallback, false);
              return;
            }
          }
          // 仅对“无 .m3u8 后缀”的地址尝试 MPEG-TS / 原生兜底（覆盖 /rtp/、/udp/、live.php 裸流）；
          // 明确为 .m3u8 的地址不再误切 mpegts.js 或 Chromium 原生 <video>
          if (!/\.m3u8(\?|$)/i.test(url)) {
            showHint('HLS 解析失败，切换 MPEG-TS 引擎...');
            void setupMpegts(video, proxyUrl(url), 'mpegts', true, true, `直播流加载失败${codeHint}，可能该频道已失效，请尝试其他频道`);
            return;
          }
          setError(`直播流加载失败${codeHint}，该源可能较慢或已失效，请点右侧「下台」切换其他线路`);
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          // 播放中网络抖动：尝试恢复拉流；连续失败达到阈值则报错退出
          liveNetRetryCount++;
          if (liveNetRetryCount > 5) {
            setError(`直播流中断${codeHint}，该源可能已失效，请尝试其他频道`);
            return;
          }
          hls.startLoad();
        }
      });
    };

    const setupMpegts = async (
      video: HTMLVideoElement,
      mediaUrl: string,
      streamType: 'flv' | 'mpegts',
      allowProxyFallback: boolean,
      fallbackToNative = false,
      failMessage?: string
    ) => {
      cleanupEngines();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let Mpegts: any;
      try {
        Mpegts = (await import('mpegts.js')).default;
      } catch {
        if (fallbackToNative) {
          setupNative(video, proxyUrl(url), true, failMessage);
          return;
        }
        setError('直播流播放模块加载失败，请检查网络后重试');
        return;
      }
      if (disposed || destroyed) return;
      if (!Mpegts.getFeatureList().mseLivePlayback) {
        if (fallbackToNative) {
          setupNative(video, proxyUrl(url), true, failMessage);
          return;
        }
        setError('当前浏览器不支持该直播流格式播放');
        return;
      }
      const isTranscodeFlv = mediaUrl.startsWith('/api/live/transcode');
      // mpegts.js 在 enableWorker=true 时以 blob: Worker 发起 fetch，必须传含 origin 的绝对 URL，
      // 否则 WorkerGlobalScope.fetch('/api/...') 会直接报 Failed to parse URL -> NetworkError
      const absoluteMediaUrl = toAbsoluteUrl(mediaUrl);
      const player = Mpegts.createPlayer(
        {
          type: streamType,
          isLive: true,
          url: absoluteMediaUrl,
        },
        isTranscodeFlv
          ? {
              // 经 ffmpeg 转封装的上游多为 5s HLS 切片，启用平滑缓冲并关闭激进追帧，彻底消除一顿一顿卡顿
              enableWorker: true,
              enableStashBuffer: true,
              stashInitialSize: 384,
              liveBufferLatencyChasing: false,
              lazyLoad: false,
              autoCleanupSourceBuffer: true,
              autoCleanupMaxBackwardDuration: 20,
              autoCleanupMinBackwardDuration: 10,
            }
          : {
              enableWorker: false,
              enableStashBuffer: false,
              stashInitialSize: 128,
              liveBufferLatencyChasing: true,
              lazyLoad: false,
            }
      );
      mpegtsRef.current = player;
      player.attachMediaElement(video);
      player.load();
      player.on(Mpegts.Events.ERROR, (errType: string) => {
        if (disposed || destroyed) return;
        if (!playbackStarted && allowProxyFallback) {
          if (!mediaUrl.startsWith(STREAM_PROXY_PREFIX)) {
            showHint('直连失败，改用代理重试...');
            void setupMpegts(video, proxyUrl(url), streamType, false, fallbackToNative, failMessage);
            return;
          }
          showHint('代理失败，尝试直连重试...');
          void setupMpegts(video, url, streamType, false, fallbackToNative, failMessage);
          return;
        }
        if (!playbackStarted && fallbackToNative) {
          showHint('切换原生播放器重试...');
          setupNative(video, proxyUrl(url), false, failMessage);
          return;
        }
        setError(failMessage || `直播流加载失败（${errType}），请尝试其他频道`);
      });
      player.play().catch(() => {});
    };

    const engine = engineOf(url);
    // 上一台/下一台：注册到播放器控制条（普通态与全屏均可见），未传不显示
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const controls: any[] = [];
    const channelBtnSvg = (path: string) =>
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px"><path d="${path}"/></svg>`;
    if (onPrevChannel) {
      controls.push({
        name: 'prev-channel',
        position: 'left',
        index: 0,
        html: channelBtnSvg('M11 19l-7-7 7-7m8 14l-7-7 7-7'),
        tooltip: '上一台',
        click: () => onPrevChannel(),
      });
    }
    if (onNextChannel) {
      controls.push({
        name: 'next-channel',
        position: 'left',
        index: 1,
        html: channelBtnSvg('M13 5l7 7-7 7M5 5l7 7-7 7'),
        tooltip: '下一台',
        click: () => onNextChannel(),
      });
    }
    // 触屏没有 hover，原生 3 秒自动隐藏会让直播控制栏（上一台/下一台）点不到
    // （issue #937）：触屏常驻、由点按视频 toggle 收起；桌面行为不变
    const touchPointer = prefersTouchPointer();
    if (touchPointer) Artplayer.CONTROL_HIDE_TIME = TOUCH_CONTROL_HIDE_MS;

    const art = new Artplayer({
      container: containerRef.current,
      url,
      // 原生容器统一用 'mp4'（仅用于选择处理函数，实际容器由浏览器嗅探）
      type: engine === 'flv' ? 'flv' : engine === 'mpegts' ? 'mpegts' : engine === 'native' ? 'mp4' : 'm3u8',
      volume: 0.9,
      autoplay: true,
      // —— 直播态：关闭点播专属能力 ——
      pip: true,
      screenshot: false,
      setting: false,
      playbackRate: false,
      aspectRatio: false,
      fullscreen: true,
      fullscreenWeb: true,
      miniProgressBar: false,
      hotkey: false,
      mutex: true,
      backdrop: true,
      playsInline: true,
      airplay: true,
      theme: '#2563eb',
      controls,
      lang: navigator.language.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en',
      moreVideoAttr: { playsInline: true },
      customType: {
        m3u8: (video: HTMLVideoElement) => {
          // 若测活已识别为广电编码（MPEG-2 / AVS+ / MP2 / AC-3）且服务端可用 ffmpeg，
          // 直接走本地实时转封装/轻转码 HTTP-FLV 流，秒开出画
          const probedCodec = useAppStore.getState().liveProbeResults[url]?.codec;
          if (probedCodec === 'transcode:audio' || probedCodec === 'transcode:full') {
            const mode = probedCodec === 'transcode:audio' ? 'audio' : 'full';
            showHint(mode === 'audio' ? '原画直通 · 音轨实时转码播放...' : '广电编码 · 本地实时转码播放...');
            void setupMpegts(video, transcodeUrl(url, mode), 'flv', false, false);
            return;
          }
          // 绝大多数 IPTV 直播源无浏览器 CORS 头且需携带 Referer / 重写分片路径；
          // 除 Android 静态导出外，默认优先走本机服务端代理（环回 <1ms 延迟，与测活出口一致，彻底消除绿点转圈）；
          const preferProxy = process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' || shouldDefaultProxyPlayback();
          const startLiveUrl = preferProxy ? proxyUrl(url) : url;
          // macOS WKWebView / Safari 优先使用原生 AVFoundation HLS 硬件解码（完美支持 H.265/HEVC/AC-3/MPEG-TS），
          // 无响应自动切对侧通道，原生失败再兜底 hls.js
          const isAppleNativeHls =
            Boolean(video.canPlayType('application/vnd.apple.mpegurl')) &&
            !/Chrome|Chromium|Edg/i.test(navigator.userAgent);
          if (isAppleNativeHls) {
            setupNative(video, startLiveUrl, true, '直播流加载失败，该频道可能已失效，请尝试其他频道', true);
          } else {
            setupHls(video, startLiveUrl, preferProxy ? 'proxy' : 'direct');
          }
        },
        flv: (video: HTMLVideoElement) => {
          const preferProxy = process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' || shouldDefaultProxyPlayback();
          const startFlvUrl = preferProxy ? proxyUrl(url) : url;
          void setupMpegts(video, startFlvUrl, 'flv', true, false);
        },
        mpegts: (video: HTMLVideoElement) => {
          const preferProxy = process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' || shouldDefaultProxyPlayback();
          const startTsUrl = preferProxy ? proxyUrl(url) : url;
          void setupMpegts(video, startTsUrl, 'mpegts', true, true);
        },
        mp4: (video: HTMLVideoElement) => {
          const preferProxy = process.env.NEXT_PUBLIC_ANDROID_EXPORT !== '1' || shouldDefaultProxyPlayback();
          const startMp4Url = preferProxy ? proxyUrl(url) : url;
          setupNative(video, startMp4Url, true);
        },
      },
    });
    artRef.current = art;
    art.on('video:loadedmetadata', () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (art as any).title = title;
      } catch { /* 忽略 */ }
    });
    art.on('video:playing', () => {
      playbackStarted = true;
      setLoading(false);
      setShowPoster(false);
      setError('');
      // 音量放大：起播后（src 已就绪）才挂增益图。默认关闭时完全不接入；
      // 跨域直连流会自动跳过，代理/hls.js 的 blob: 源可安全放大；失败一律原样播放。
      if (volumeBoostSettingRef.current && !volumeBoostRef.current) {
        volumeBoostRef.current = attachVolumeBoost(art.video);
      }
    });
    art.on('video:error', () => {
      // mpegts / setupNative / hls 各自管理错误与代理回退；这里仅兜底未接管的未知错误
      if (!mpegtsRef.current && !nativeCleanup && !hlsRef.current) {
        setError('视频播放失败，请尝试其他频道');
      }
    });
    art.on('ready', () => {
      // 直播隐藏进度条（ArtPlayer 无原生 isLive 开关）
      try {
        const progress = art.controls?.progress as HTMLElement | undefined;
        if (progress) progress.style.display = 'none';
      } catch { /* 忽略 */ }
    });

    // 20s 内未起播则提示（给直连 5s -> 代理 -> 引擎回退留足时间）
    const startTimer = setTimeout(() => {
      if (!playbackStarted && !disposed && !destroyed) {
        setError('频道加载超时，可能该源已失效，请尝试其他频道');
      }
    }, 20000);

    return () => {
      disposed = true;
      clearTimeout(startTimer);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      cleanupEngines();
      volumeBoostRef.current?.dispose();
      volumeBoostRef.current = null;
      art.destroy();
      artRef.current = null;
      // CONTROL_HIDE_TIME 是全局 static：恢复库默认值，避免影响后续挂载的其它播放器
      if (touchPointer) Artplayer.CONTROL_HIDE_TIME = ART_DEFAULT_CONTROL_HIDE_MS;
      destroyed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, retryNonce, onPrevChannel, onNextChannel]);

  // —— 音量放大开关：播放中改设置即时生效，不必等重新起播 ——
  // 关闭走「单位增益直通」而不是拆链：createMediaElementSource 之后元素输出只走
  // 音频图，拆链会永久静音且无法恢复直连，所以只旁路增益与限幅。
  useEffect(() => {
    const video = artRef.current?.video as HTMLVideoElement | undefined;
    if (!video) return;
    if (volumeBoost) {
      volumeBoostRef.current = attachVolumeBoost(video) ?? volumeBoostRef.current;
      volumeBoostRef.current?.setBoost(true);
    } else {
      volumeBoostRef.current?.setBoost(false);
    }
  }, [volumeBoost]);

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" />
      {/* 起播前的品牌占位图 */}
      {showPoster && !error && (
        <div
          className="absolute inset-0 bg-black pointer-events-none"
          style={{
            backgroundImage: 'url(/icons/player-poster.svg)',
            backgroundSize: 'contain',
            backgroundPosition: 'center',
            backgroundRepeat: 'no-repeat',
          }}
        />
      )}
      {/* LIVE 呼吸标识 */}
      {!error && (
        <div className="absolute top-3 right-3 flex items-center gap-1.5 bg-black/60 px-2 py-1 rounded-full pointer-events-none">
          <span className="live-dot" />
          <span className="text-[11px] font-semibold text-white tracking-wider">LIVE</span>
        </div>
      )}
      {/* 换台 OSD：频道名（全屏内同样可见） */}
      {osdTitle && !error && (
        <div className="absolute top-3 left-3 flex items-center max-w-[70%] bg-black/60 px-3 py-1.5 rounded-full pointer-events-none animate-fade-in">
          <span className="text-sm font-medium text-white truncate">{osdTitle}</span>
        </div>
      )}
      {loading && !error && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/40 pointer-events-none">
          <Spinner size="lg" tone="onDark" />
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/80">
          <p className="text-danger text-sm px-4 text-center">{error}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              className="btn-ghost text-xs !bg-white/10 !text-white !border-white/20"
              onClick={() => {
                // 重建播放器实例即可，无需整页刷新
                setError('');
                setHint('');
                setRetryNonce((n) => n + 1);
              }}
            >
              重新加载
            </button>
            {ffmpegInstalled === false && (
              <button
                type="button"
                disabled={installingFfmpeg}
                className="btn-primary text-xs px-3.5 py-1.5 disabled:opacity-50"
                onClick={async () => {
                  setInstallingFfmpeg(true);
                  try {
                    const res = await fetch('/api/live/transcode', { method: 'POST' });
                    const data = (await res.json()) as { installed?: boolean; error?: string };
                    if (!res.ok || !data.installed) throw new Error(data.error || '安装失败');
                    setFfmpegInstalled(true);
                    setError('');
                    setHint('');
                    setRetryNonce((n) => n + 1);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : '解码器安装失败');
                  } finally {
                    setInstallingFfmpeg(false);
                  }
                }}
              >
                {installingFfmpeg ? '正在安装解码器…' : '⚡ 一键安装广电解码器并重试'}
              </button>
            )}
          </div>
        </div>
      )}
      {hint && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 bg-black/70 text-white text-sm px-3 py-1.5 rounded-full pointer-events-none animate-fade-in">
          {hint}
        </div>
      )}
    </div>
  );
}
