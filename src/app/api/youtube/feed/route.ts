import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import {
  extractChannelIdFromInput,
  isValidYouTubeChannelId,
  parseYouTubeAtomXml,
} from '@/lib/youtube-rss';
import { readTextWithLimit } from '@/lib/upstream-limits';

export const runtime = 'nodejs';

const YT_RSS_TTL_MS = 10 * 60 * 1000;

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const { searchParams } = new URL(req.url);
  const channelId = (searchParams.get('channelId') || '').trim();
  if (!isValidYouTubeChannelId(channelId)) {
    return NextResponse.json({ error: '无效的 YouTube 频道 ID' }, { status: 400 });
  }

  const cacheKey = `yt-rss:v1:${channelId}`;
  const hit = getCache<ReturnType<typeof parseYouTubeAtomXml>>(cacheKey);
  if (hit) return NextResponse.json(hit);

  try {
    const res = await fetchUpstream(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
      {
        timeoutMs: 9000,
        headers: { Accept: 'application/atom+xml, application/xml, text/xml' },
      }
    );
    if (!res.ok) {
      return NextResponse.json({ error: `YouTube RSS 返回 HTTP ${res.status}` }, { status: 502 });
    }
    const xml = await readTextWithLimit(res, 2 * 1024 * 1024, 'YouTube RSS');
    const parsed = parseYouTubeAtomXml(xml);
    if (parsed.videos.length > 0) setCache(cacheKey, parsed, YT_RSS_TTL_MS);
    return NextResponse.json(parsed);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '拉取 YouTube 频道失败（请检查代理网络）' },
      { status: 502 }
    );
  }
}

/** 支持输入 @handle 或任意 YouTube 频道主页 URL，自动解析出 channel_id 与频道名称 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  try {
    const body = (await req.json()) as { input?: string };
    const raw = (body.input || '').trim();
    if (!raw) {
      return NextResponse.json({ error: '请输入 YouTube 频道链接、@handle 或 UC 开头的频道 ID' }, { status: 400 });
    }

    let channelId = extractChannelIdFromInput(raw);
    if (!channelId) {
      const targetUrl = /^https?:\/\//i.test(raw)
        ? raw
        : raw.startsWith('@')
          ? `https://www.youtube.com/${raw}`
          : `https://www.youtube.com/@${raw}`;
      if (!/^https?:\/\/(www\.|m\.)?youtube\.com\//i.test(targetUrl)) {
        return NextResponse.json({ error: '仅支持 youtube.com 频道链接或 @handle' }, { status: 400 });
      }
      const res = await fetchUpstream(targetUrl, {
        timeoutMs: 9000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (!res.ok) {
        return NextResponse.json({ error: `无法访问频道主页（HTTP ${res.status}）` }, { status: 502 });
      }
      const html = await readTextWithLimit(res, 3 * 1024 * 1024, 'YouTube 频道页');
      const m =
        /"externalId":"(UC[0-9A-Za-z_-]{20,26})"/.exec(html) ||
        /"browseId":"(UC[0-9A-Za-z_-]{20,26})"/.exec(html) ||
        /channel_id=(UC[0-9A-Za-z_-]{20,26})/.exec(html);
      if (!m) {
        return NextResponse.json({ error: '未能从该页面解析出频道 ID，请确认链接有效' }, { status: 400 });
      }
      channelId = m[1];
    }

    const rssRes = await fetchUpstream(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
      { timeoutMs: 9000 }
    );
    let name = channelId;
    if (rssRes.ok) {
      const xml = await readTextWithLimit(rssRes, 2 * 1024 * 1024, 'YouTube RSS');
      name = parseYouTubeAtomXml(xml).channelName || channelId;
    }

    return NextResponse.json({ channelId, name });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '解析频道失败（请检查代理网络）' },
      { status: 502 }
    );
  }
}
