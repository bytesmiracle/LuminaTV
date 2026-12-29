import type { MusicTrack } from './music-providers';

export interface PodcastFeedItem {
  id: string;
  name: string;
  url: string;
  category: string;
  author?: string;
}

/** 内置主流公开中文播客 RSS（均经实测 200 OK 且含音频直链） */
export const DEFAULT_PODCAST_FEEDS: PodcastFeedItem[] = [
  {
    id: 'podcast_gadio',
    name: '机核 GADIO',
    url: 'https://alioss.gcores.com/feeds/apple_podcast_v1.xml',
    category: '游戏文化',
    author: '机核网',
  },
  {
    id: 'podcast_storyfm',
    name: '故事FM',
    url: 'https://feeds.storyfm.cn/storyfm.xml',
    category: '纪实故事',
    author: '故事FM',
  },
  {
    id: 'podcast_zaokafei',
    name: '声动早咖啡',
    url: 'https://www.ximalaya.com/album/51076156.xml',
    category: '商业科技',
    author: '声动活泼',
  },
  {
    id: 'podcast_guigu101',
    name: '硅谷101',
    url: 'https://feeds.fireside.fm/sv101/rss',
    category: '科技前沿',
    author: '硅谷101',
  },
  {
    id: 'podcast_etw',
    name: '声东击西',
    url: 'https://etw.fm/rss',
    category: '文化观察',
    author: '声动活泼',
  },
  {
    id: 'podcast_business',
    name: '商业就是这样',
    url: 'https://www.ximalaya.com/album/46587439.xml',
    category: '商业财经',
    author: '商业就是这样',
  },
  {
    id: 'podcast_ritan',
    name: '日谈公园',
    url: 'https://www.ximalaya.com/album/5574153.xml',
    category: '生活文化',
    author: '日谈公园',
  },
];

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1]) : '';
}

function extractAttr(block: string, tag: string, attr: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*\\b${attr}=["']([^"']+)["'][^>]*>`, 'i');
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1]) : '';
}

/** 将标准 Podcast RSS XML 解析为 MusicTrack 列表 */
export function parsePodcastRssXml(
  xml: string,
  meta: { feedId: string; feedName?: string; fallbackAuthor?: string }
): { title: string; coverUrl: string; tracks: MusicTrack[] } {
  const channelSplit = xml.split(/<item\b/i);
  const channelHeader = channelSplit[0] || '';
  const channelTitle = extractTag(channelHeader, 'title') || meta.feedName || '中文播客';
  const channelAuthor =
    extractTag(channelHeader, 'itunes:author') || meta.fallbackAuthor || channelTitle;
  const channelCover =
    extractAttr(channelHeader, 'itunes:image', 'href') ||
    extractTag(extractTag(channelHeader, 'image') ? channelHeader : '', 'url') ||
    '';

  const tracks: MusicTrack[] = [];
  const itemRe = /<item\b[\s\S]*?<\/item>/gi;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = itemRe.exec(xml)) !== null && tracks.length < 40) {
    const block = m[0];
    const audioUrl = extractAttr(block, 'enclosure', 'url');
    if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) continue;
    const title = extractTag(block, 'title');
    if (!title) continue;
    const epCover = extractAttr(block, 'itunes:image', 'href') || channelCover;
    const epAuthor = extractTag(block, 'itunes:author') || channelAuthor;
    const pubRaw = extractTag(block, 'pubDate');
    const dateLabel = pubRaw ? pubRaw.replace(/,\s*/, ' ').slice(0, 16) : '';
    idx += 1;
    tracks.push({
      id: `${meta.feedId}_${idx}_${audioUrl.slice(-18).replace(/[^a-zA-Z0-9]/g, '')}`,
      name: title,
      artist: epAuthor,
      album: dateLabel ? `${channelTitle} · ${dateLabel}` : channelTitle,
      source: 'podcast',
      coverUrl: epCover || undefined,
      directUrl: audioUrl,
      isRadio: false,
    });
  }

  return { title: channelTitle, coverUrl: channelCover, tracks };
}
