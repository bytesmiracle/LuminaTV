import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { checkLiveUrlAllowed } from '@/lib/ssrf';
import { fetchUpstream } from '@/lib/fetch-utils';
import { getLiveCache, setLiveCache } from '@/lib/live-cache';
import { MAX_LIVE_PLAYLIST_BYTES, readTextWithLimit } from '@/lib/upstream-limits';
import { parseM3u } from '@/lib/m3u-parser';
import type { LivePlaylistResponse } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FRESH_TTL_MS = 15 * 60 * 1000;
const STALE_TTL_MS = 60 * 60 * 1000;
const bgRefreshing = new Set<string>();

interface CachedLivePlaylist {
  data: LivePlaylistResponse;
  savedAt: number;
}

function cacheKey(url: string): string {
  return `live:playlist:v2:${url}`;
}

/** 对 raw.githubusercontent.com 构造 jsDelivr + 原站并发竞速地址，显著降低国内加载延迟 */
function buildPlaylistMirrorUrls(rawUrl: string): string[] {
  const m = rawUrl.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i);
  if (!m) return [rawUrl];
  const [, owner, repo, branch, filePath] = m;
  const jsdelivr = `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${filePath}`;
  const ghProxy = `https://gh-proxy.com/${rawUrl}`;
  return [jsdelivr, rawUrl, ghProxy];
}

async function fetchPlaylistTextFast(url: string): Promise<string> {
  const candidates = buildPlaylistMirrorUrls(url);
  if (candidates.length === 1) {
    const res = await fetchUpstream(url, { timeoutMs: 12000, retries: 1, allowPrivate: true });
    if (!res.ok) throw new Error(`订阅地址请求失败: ${res.status}`);
    return readTextWithLimit(res, MAX_LIVE_PLAYLIST_BYTES, '直播订阅');
  }

  // 多镜像并发竞速：谁先返回有效 M3U 文本就立刻采纳，其余自动取消
  const controllers = candidates.map(() => new AbortController());
  try {
    return await Promise.any(
      candidates.map(async (target, idx) => {
        const res = await fetchUpstream(target, {
          timeoutMs: 9000,
          retries: 0,
          allowPrivate: true,
          signal: controllers[idx].signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await readTextWithLimit(res, MAX_LIVE_PLAYLIST_BYTES, '直播订阅');
        if (!text.includes('#EXTINF') && !text.includes('#EXTM3U')) {
          throw new Error('非有效 M3U 响应');
        }
        // 中止其余较慢镜像请求
        controllers.forEach((c, i) => {
          if (i !== idx) c.abort();
        });
        return text;
      })
    );
  } catch (err) {
    if (err instanceof AggregateError && err.errors.length > 0) {
      throw err.errors[0];
    }
    throw err;
  }
}

async function loadAndCachePlaylist(url: string): Promise<LivePlaylistResponse> {
  const text = await fetchPlaylistTextFast(url);
  const channels = parseM3u(text, url);
  const groups = [...new Set(channels.map((c) => c.group).filter((g): g is string => Boolean(g)))].sort(
    (a, b) => a.localeCompare(b, 'zh')
  );
  const playlist: LivePlaylistResponse = { name: extractPlaylistName(text), channels, groups };
  setLiveCache(cacheKey(url), { data: playlist, savedAt: Date.now() }, STALE_TTL_MS, text.length);
  return playlist;
}

function extractPlaylistName(content: string): string | undefined {
  const m = content.match(/^#PLAYLIST:(.+)$/m);
  const name = m?.[1]?.trim();
  return name || undefined;
}

/** 反序列化为 M3U 文本（订阅导出用） */
function toM3uText(playlist: LivePlaylistResponse): string {
  const esc = (s: string) => s.replace(/"/g, "'");
  const lines = ['#EXTM3U'];
  if (playlist.name) lines.push(`#PLAYLIST:${playlist.name}`);
  for (const c of playlist.channels) {
    const attrs = [
      `tvg-id="${esc(c.tvgId || c.id)}"`,
      c.rawName ? `tvg-name="${esc(c.rawName)}"` : '',
      c.logo ? `tvg-logo="${esc(c.logo)}"` : '',
      `group-title="${esc(c.group || '')}"`,
    ]
      .filter(Boolean)
      .join(' ');
    lines.push(`#EXTINF:-1 ${attrs},${c.name}`);
    lines.push(c.url);
  }
  return lines.join('\n');
}

/**
 * 拉取并解析 M3U 直播订阅。
 * GET /api/live/playlist?url=<m3u>&force=1&format=json|m3u
 * - 服务端缓存 10 分钟，force=1 跳过缓存强制刷新；
 * - format=m3u 返回解析后的标准 M3U 文本（订阅导出）。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = new URL(req.url).searchParams;
  const url = sp.get('url')?.trim();
  if (!url) return jsonError('缺少 url 参数', 400);
  const format = sp.get('format') || 'json';
  const force = sp.get('force') === '1';

  // 直播专用校验：默认拒绝内网，部署者可设 LIVE_ALLOW_PRIVATE=1 放行自建 IPTV
  const verdict = await checkLiveUrlAllowed(url);
  if (!verdict.ok) return jsonError(verdict.reason, 403);

  // 直播专用缓存：支持 stale-while-revalidate（15分钟内直出，15~60分钟秒出旧缓存并后台静默刷新）
  const cached = force ? undefined : getLiveCache<CachedLivePlaylist>(cacheKey(url));
  let playlist: LivePlaylistResponse | undefined;
  if (cached) {
    playlist = cached.data;
    if (Date.now() - cached.savedAt > FRESH_TTL_MS && !bgRefreshing.has(url)) {
      bgRefreshing.add(url);
      void loadAndCachePlaylist(url)
        .catch(() => {})
        .finally(() => {
          bgRefreshing.delete(url);
        });
    }
  } else {
    try {
      playlist = await loadAndCachePlaylist(url);
    } catch (err) {
      return jsonError(`订阅地址请求失败: ${err instanceof Error ? err.message : '未知错误'}`, 502);
    }
  }

  if (format === 'm3u') {
    return new NextResponse(toM3uText(playlist), {
      headers: {
        'Content-Type': 'audio/x-mpegurl; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  return NextResponse.json(playlist, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
