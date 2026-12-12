'use client';

import { useEffect, useRef, useState } from 'react';
import Artplayer from 'artplayer';
import Hls, { type HlsConfig } from 'hls.js';
import { Spinner } from './states';
import { prefersTouchPointer } from '@/lib/touch-pointer';
import { ART_DEFAULT_CONTROL_HIDE_MS, TOUCH_CONTROL_HIDE_MS } from '@/lib/control-hide';
import { attachVolumeBoost, type VolumeBoostHandle } from '@/lib/volume-boost';
import { shouldDefaultProxyPlayback } from '@/lib/hls-loader';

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

/** 浏览器原生可播的直链容器（非 HLS/FLV） */
const NATIVE_MEDIA_RE = /\.(mp4|m4v|webm|ogv|ogg|mov)(\?|$)/i;

type Engine = 'hls' | 'flv' | 'native';

function engineOf(url: string): Engine {
  if (isFlvUrl(url)) return 'flv';
  if (NATIVE_MEDIA_RE.test(url)) return 'native';
  return 'hls';
}

function proxyUrl(url: string): string {
  return STREAM_PROXY_BASE + encodeURIComponent(url);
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
      const hlsConfig: Partial<HlsConfig> = {
        debug: false,
        enableWorker: true,
        liveSyncDurationCount: 3,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 20,
        maxMaxBufferLength: 40,
        manifestLoadingMaxRetry: 2,
        manifestLoadingRetryDelay: 1000,
        fragLoadingMaxRetry: 4,
        fragLoadingRetryDelay: 800,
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
          // HLS 直连与代理均失败：可能是"无 .m3u8 后缀但内容是 MP4"的源，回退原生播放
          showHint('HLS 解析失败，尝试原生播放...');
          setupNative(video, url, true, `直播流加载失败${codeHint}，可能该频道已失效，请尝试其他频道`);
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

    const setupFlv = async (
      video: HTMLVideoElement,
      mediaUrl: string,
      allowProxyFallback: boolean
    ) => {
      cleanupEngines();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let Mpegts: any;
      try {
        Mpegts = (await import('mpegts.js')).default;
      } catch {
        setError('FLV 播放模块加载失败，请检查网络后重试');
        return;
      }
      if (disposed || destroyed) return;
      if (!Mpegts.getFeatureList().mseLivePlayback) {
        setError('当前浏览器不支持 FLV 直播播放');
        return;
      }
      const player = Mpegts.createPlayer(
        {
          type: 'flv',
          isLive: true,
          url: mediaUrl,
        },
        {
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
            void setupFlv(video, proxyUrl(url), false);
            return;
          }
          showHint('代理失败，尝试直连重试...');
          void setupFlv(video, url, false);
          return;
        }
        setError(`直播流加载失败（${errType}），请尝试其他频道`);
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
      type: engine === 'flv' ? 'flv' : engine === 'native' ? 'mp4' : 'm3u8',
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
          const preferProxy = shouldDefaultProxyPlayback();
          const startLiveUrl = preferProxy ? proxyUrl(url) : url;
          // macOS WKWebView / Safari 优先使用原生 AVFoundation HLS 硬件解码（完美支持 H.265/HEVC/AC-3/MPEG-TS），
          // 5 秒直连无响应自动切服务端代理，原生失败再兜底 hls.js；局域网设备默认直接走服务器代理拉流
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
          const startFlvUrl = shouldDefaultProxyPlayback() ? proxyUrl(url) : url;
          void setupFlv(video, startFlvUrl, true);
        },
        mp4: (video: HTMLVideoElement) => {
          const startMp4Url = shouldDefaultProxyPlayback() ? proxyUrl(url) : url;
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
          <span className="text-[10px] font-semibold text-white tracking-wider">LIVE</span>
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
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80">
          <p className="text-danger text-sm px-4 text-center">{error}</p>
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
