import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fetchUpstream } from './fetch-utils';
import { assertSha256, fetchReleaseAsset } from './release-verify';
import { checkUpstreamAllowed } from './ssrf';

const execFileAsync = promisify(execFile);

export type BrowserCookieSource = 'none' | 'edge' | 'chrome';

export interface YtDlpStatus {
  installed: boolean;
  version: string;
  binPath: string;
  platform: string;
}

export interface YtDlpExtractResult {
  title: string;
  uploader: string;
  duration: number;
  thumbnail: string;
  extractor: string;
  streamUrl: string;
  ext: string;
  webpageUrl: string;
}

function getManagedBinPath(): string {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'yt-dlp.exe' : 'yt-dlp';
  const base =
    process.env.LUMINA_DATA_DIR ||
    path.join(process.cwd(), 'data');
  return path.join(base, 'bin', binName);
}

async function probeBinVersion(bin: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 6000 });
    const v = stdout.trim().split(/\r?\n/)[0]?.trim() || '';
    return v || null;
  } catch {
    return null;
  }
}

export async function resolveYtDlpBinary(): Promise<{ bin: string; version: string } | null> {
  const managed = getManagedBinPath();
  if (fs.existsSync(managed)) {
    const v = await probeBinVersion(managed);
    if (v) return { bin: managed, version: v };
  }
  const sysCmd = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const sysVer = await probeBinVersion(sysCmd);
  if (sysVer) return { bin: sysCmd, version: sysVer };
  return null;
}

export async function getYtDlpStatus(): Promise<YtDlpStatus> {
  const found = await resolveYtDlpBinary();
  return {
    installed: Boolean(found),
    version: found?.version || '',
    binPath: found?.bin || getManagedBinPath(),
    platform: `${process.platform}/${os.arch()}`,
  };
}

function getDownloadAssetName(): string {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  return 'yt-dlp';
}

let installInFlight: Promise<YtDlpStatus> | null = null;

export async function installOrUpdateYtDlp(): Promise<YtDlpStatus> {
  if (installInFlight) return installInFlight;
  installInFlight = runInstallOrUpdateYtDlp().finally(() => {
    installInFlight = null;
  });
  return installInFlight;
}

async function runInstallOrUpdateYtDlp(): Promise<YtDlpStatus> {
  const asset = getDownloadAssetName();
  const { url: originUrl, sha256 } = await fetchReleaseAsset('yt-dlp/yt-dlp', asset, 'SHA2-256SUMS');
  const candidates = [
    originUrl,
    `https://gh-proxy.com/${originUrl}`,
  ];

  const targetPath = getManagedBinPath();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp`;

  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      const res = await fetchUpstream(url, { timeoutMs: 45_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1024 * 500) {
        throw new Error('下载文件体积异常，可能被拦截');
      }
      fs.writeFileSync(tmpPath, buf);
      await assertSha256(tmpPath, sha256);
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpPath, 0o755);
      }
      fs.renameSync(tmpPath, targetPath);
      const st = await getYtDlpStatus();
      if (!st.installed) throw new Error('yt-dlp 校验失败');
      return st;
    } catch (err) {
      lastErr = err;
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        /* ignore */
      }
    }
  }
  throw new Error(
    lastErr instanceof Error ? `下载 yt-dlp 失败：${lastErr.message}` : '下载 yt-dlp 失败'
  );
}

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const DRM_CN_VIDEO_RE = /^https?:\/\/[^/]*(youku\.com|v\.qq\.com|iqiyi\.com|mgtv\.com)\b/i;
const CN_DIRECT_HOST_RE = /^https?:\/\/[^/]*(douyin\.com|iesdouyin\.com|bilibili\.com|b23\.tv|xiaohongshu\.com|xhslink\.com|weibo\.com|kuaishou\.com|ixigua\.com|acfun\.cn)\b/i;

function extractDouyinVideoId(rawUrl: string): string | null {
  const m1 = /[?&](?:modal_id|vid)=(\d{15,22})/i.exec(rawUrl);
  if (m1) return m1[1];
  const m2 = /\/(?:video|note)\/(\d{15,22})/i.exec(rawUrl);
  if (m2) return m2[1];
  return null;
}

function isDouyinHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === 'douyin.com' ||
      host.endsWith('.douyin.com') ||
      host === 'iesdouyin.com' ||
      host.endsWith('.iesdouyin.com')
    );
  } catch {
    return false;
  }
}

/**
 * 抖音免 Cookie / 免 yt-dlp 无水印直链解析：
 * 支持 v.douyin.com 短链、douyin.com/video/ID、douyin.com/jingxuan?modal_id=ID 等全格式。
 */
async function tryExtractDouyinDirect(rawUrl: string): Promise<YtDlpExtractResult | null> {
  if (!isDouyinHost(rawUrl)) return null;

  let videoId = extractDouyinVideoId(rawUrl);
  if (!videoId) {
    // 短链（v.douyin.com）跟随 302 拿到真实 URL 中的视频 ID
    const r = await fetch(rawUrl, {
      redirect: 'follow',
      headers: { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      signal: AbortSignal.timeout(10_000),
    });
    videoId = extractDouyinVideoId(r.url);
    if (!videoId) {
      const body = await r.text();
      videoId = extractDouyinVideoId(body);
    }
  }
  if (!videoId) return null;

  const shareUrl = `https://www.iesdouyin.com/share/video/${videoId}/`;
  const res = await fetch(shareUrl, {
    headers: { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) return null;
  const html = await res.text();
  const m = /window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})<\/script>/.exec(html);
  if (!m) return null;

  const routerData = JSON.parse(m[1]) as {
    loaderData?: Record<
      string,
      {
        videoInfoRes?: {
          item_list?: Array<{
            desc?: string;
            duration?: number;
            author?: { nickname?: string };
            video?: {
              duration?: number;
              cover?: { url_list?: string[] };
              origin_cover?: { url_list?: string[] };
              play_addr?: { url_list?: string[] };
            };
          }>;
        };
      }
    >;
  };

  const loaderEntries = Object.values(routerData.loaderData || {});
  const item = loaderEntries
    .map((v) => v?.videoInfoRes?.item_list?.[0])
    .find((v) => Boolean(v?.video?.play_addr?.url_list?.[0]));

  const rawPlay = item?.video?.play_addr?.url_list?.[0];
  if (!rawPlay) return null;
  const noWmUrl = rawPlay.replace('/playwm/', '/play/');

  // 跟随一次重定向拿最终 CDN MP4 直链（避免播放器因 UA/Referer 差异卡顿）
  let finalMp4 = noWmUrl;
  try {
    const hop = await fetch(noWmUrl, {
      redirect: 'manual',
      headers: { 'User-Agent': MOBILE_UA },
      signal: AbortSignal.timeout(8_000),
    });
    const loc = hop.headers.get('location');
    if (loc && /^https?:\/\//i.test(loc) && (await checkUpstreamAllowed(loc)).ok) {
      finalMp4 = loc;
    }
  } catch {
    /* 保留原直链 */
  }

  const durMs = Number(item?.video?.duration || item?.duration || 0);
  const cover =
    item?.video?.cover?.url_list?.[0] || item?.video?.origin_cover?.url_list?.[0] || '';

  return {
    title: (item?.desc || `抖音视频 ${videoId}`).trim(),
    uploader: item?.author?.nickname || '抖音',
    duration: durMs > 1000 ? Math.round(durMs / 1000) : durMs,
    thumbnail: cover,
    extractor: '抖音（无水印直连）',
    streamUrl: finalMp4,
    ext: 'mp4',
    webpageUrl: `https://www.douyin.com/video/${videoId}`,
  };
}

export async function extractWithYtDlp(
  rawUrl: string,
  browserCookies: BrowserCookieSource = 'none'
): Promise<YtDlpExtractResult> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('请输入以 http:// 或 https:// 开头的视频链接');
  }
  if (DRM_CN_VIDEO_RE.test(url)) {
    throw new Error(
      '优酷 / 腾讯视频 / 爱奇艺 / 芒果TV 受 DRM 版权加密与风控限制，无法直链解析；请直接在首页搜索片名免费观看全集'
    );
  }
  const verdict = await checkUpstreamAllowed(url);
  if (!verdict.ok) {
    throw new Error(verdict.reason);
  }

  // 抖音链接优先走内置免 Cookie 无水印解析，不依赖 yt-dlp
  try {
    const douyin = await tryExtractDouyinDirect(url);
    if (douyin) return douyin;
  } catch {
    /* 失败时继续回落 yt-dlp */
  }

  const found = await resolveYtDlpBinary();
  if (!found) {
    throw new Error('尚未安装 yt-dlp，请先点击「一键下载 yt-dlp」');
  }

  const args = [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--no-check-certificates',
    '-f',
    'best[ext=mp4]/best',
  ];
  if (browserCookies === 'edge' || browserCookies === 'chrome') {
    args.push('--cookies-from-browser', browserCookies);
  }
  args.push('--', url);

  // 国内站点优先剥离系统代理直连，避免代理软件触发 SSL UNEXPECTED_EOF
  const directEnv: NodeJS.ProcessEnv = { ...process.env };
  delete directEnv.HTTP_PROXY;
  delete directEnv.HTTPS_PROXY;
  delete directEnv.ALL_PROXY;
  delete directEnv.http_proxy;
  delete directEnv.https_proxy;
  delete directEnv.all_proxy;

  let stdout = '';
  try {
    const res = await execFileAsync(found.bin, args, {
      timeout: 35_000,
      maxBuffer: 16 * 1024 * 1024,
      env: CN_DIRECT_HOST_RE.test(url) ? directEnv : process.env,
    });
    stdout = res.stdout;
  } catch (err) {
    const stderr = (err as { stderr?: string })?.stderr || '';
    const hint = stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || (err instanceof Error ? err.message : '解析失败');
    throw new Error(hint.slice(0, 260));
  }

  const info = JSON.parse(stdout) as {
    title?: string;
    uploader?: string;
    channel?: string;
    duration?: number;
    thumbnail?: string;
    extractor_key?: string;
    extractor?: string;
    url?: string;
    ext?: string;
    webpage_url?: string;
    requested_formats?: Array<{ url?: string; ext?: string; vcodec?: string }>;
    formats?: Array<{ url?: string; ext?: string; vcodec?: string; acodec?: string }>;
  };

  let streamUrl = info.url || '';
  if (!streamUrl && Array.isArray(info.formats)) {
    const progressive = [...info.formats]
      .reverse()
      .find((f) => f.url && f.vcodec !== 'none' && f.acodec !== 'none');
    streamUrl = progressive?.url || info.formats[info.formats.length - 1]?.url || '';
  }
  if (!streamUrl && Array.isArray(info.requested_formats)) {
    streamUrl = info.requested_formats[0]?.url || '';
  }
  if (!streamUrl) {
    throw new Error('未能提取到可播放的视频直链');
  }

  return {
    title: info.title || '未命名视频',
    uploader: info.uploader || info.channel || '',
    duration: Number(info.duration || 0) || 0,
    thumbnail: info.thumbnail || '',
    extractor: info.extractor_key || info.extractor || 'Web',
    streamUrl,
    ext: info.ext || 'mp4',
    webpageUrl: info.webpage_url || url,
  };
}
