import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { DEFAULT_PODCAST_FEEDS, parsePodcastRssXml } from '@/lib/podcast';
import { checkUpstreamAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';

const PODCAST_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_RSS_BYTES = 2 * 1024 * 1024;
const TARGET_ITEMS = 45;

/**
 * 流式读取播客 RSS 前缀：长寿播客完整 XML 往往超过 6~15 MB，
 * 读够最新 45 期 </item> 或达到 2MB 即主动断开，既极速又永不因体积超限报错。
 */
async function readPodcastRssPrefix(res: Response): Promise<string> {
  if (!res.body) return (await res.text()).slice(0, MAX_RSS_BYTES);
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let text = '';
  let totalBytes = 0;
  let itemCount = 0;

  try {
    while (totalBytes < MAX_RSS_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      const chunk = decoder.decode(value, { stream: true });
      text += chunk;
      const matches = chunk.match(/<\/item>/gi);
      if (matches) itemCount += matches.length;
      if (itemCount >= TARGET_ITEMS) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    text += decoder.decode();
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return text;
}

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const { searchParams } = new URL(req.url);
  const feedId = (searchParams.get('id') || '').trim();
  const customUrl = (searchParams.get('url') || '').trim();

  const preset = DEFAULT_PODCAST_FEEDS.find((f) => f.id === feedId);
  const targetUrl = customUrl || preset?.url || DEFAULT_PODCAST_FEEDS[0].url;
  const effectiveId =
    preset?.id ||
    (customUrl
      ? `custom_${Buffer.from(customUrl).toString('base64url').slice(0, 12)}`
      : DEFAULT_PODCAST_FEEDS[0].id);

  if (!/^https?:\/\//i.test(targetUrl)) {
    return NextResponse.json({ error: '无效的播客 RSS 地址' }, { status: 400 });
  }
  const verdict = await checkUpstreamAllowed(targetUrl);
  if (!verdict.ok) {
    return NextResponse.json({ error: verdict.reason }, { status: 403 });
  }

  const cacheKey = `podcast:v2:${targetUrl}`;
  const hit = getCache<ReturnType<typeof parsePodcastRssXml>>(cacheKey);
  if (hit) {
    return NextResponse.json(hit);
  }

  try {
    const res = await fetchUpstream(targetUrl, {
      timeoutMs: 12_000,
      headers: {
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
        'User-Agent': 'LuminaTV-Podcast/1.0',
      },
    });
    if (!res.ok) {
      return NextResponse.json({ error: `播客源返回 HTTP ${res.status}` }, { status: 502 });
    }
    const xml = await readPodcastRssPrefix(res);
    const parsed = parsePodcastRssXml(xml, {
      feedId: effectiveId,
      feedName: preset?.name,
      fallbackAuthor: preset?.author,
    });
    if (parsed.tracks.length > 0) {
      setCache(cacheKey, parsed, PODCAST_CACHE_TTL_MS);
    }
    return NextResponse.json(parsed);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '播客 RSS 拉取失败' },
      { status: 502 }
    );
  }
}
