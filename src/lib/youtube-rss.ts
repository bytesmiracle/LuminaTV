export interface YouTubeChannelItem {
  id: string;
  name: string;
  category: string;
  handle?: string;
}

export interface YouTubeVideoItem {
  videoId: string;
  title: string;
  channelId: string;
  channelName: string;
  published: string;
  thumbnail: string;
  views?: number;
}

/** 默认非政治、纯生活娱乐/科技/纪录片/音乐现场示例频道（用户可自由增删） */
export const DEFAULT_YOUTUBE_CHANNELS: YouTubeChannelItem[] = [
  { id: 'UCBJycsmduvYEL83R_U4JriQ', name: 'MKBHD', category: '科技数码', handle: '@mkbhd' },
  { id: 'UCHnyfMqiRRG1u-2MsSQLbXA', name: 'Veritasium', category: '硬核科普', handle: '@veritasium' },
  { id: 'UCsXVk37bltHxD1rDPwtNM8Q', name: 'Kurzgesagt', category: '动画科普', handle: '@kurzgesagt' },
  { id: 'UCwmZiChSryoWQCZMIQezgTg', name: 'BBC Earth', category: '自然纪录', handle: '@bbcearth' },
  { id: 'UCpVm7bg6pXKo1Pr6k5kxG9A', name: 'National Geographic', category: '国家地理', handle: '@NatGeo' },
  { id: 'UC4eYXhJI4-7wSWc8UNRwD4A', name: 'NPR Music (Tiny Desk)', category: '音乐现场', handle: '@nprmusic' },
];

const CHANNEL_ID_RE = /^UC[0-9A-Za-z_-]{20,26}$/;

export function isValidYouTubeChannelId(raw: string): boolean {
  return CHANNEL_ID_RE.test(raw.trim());
}

export function extractChannelIdFromInput(raw: string): string | null {
  const s = raw.trim();
  if (isValidYouTubeChannelId(s)) return s;
  const m = /youtube\.com\/channel\/(UC[0-9A-Za-z_-]{20,26})/i.exec(s);
  return m ? m[1] : null;
}

function decodeXml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function tagText(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  return m ? decodeXml(m[1]) : '';
}

/** 解析 YouTube 官方 Atom RSS（feeds/videos.xml?channel_id=...） */
export function parseYouTubeAtomXml(xml: string): { channelName: string; videos: YouTubeVideoItem[] } {
  const header = xml.split(/<entry\b/i)[0] || '';
  const channelName = tagText(header, 'title') || 'YouTube 频道';
  const videos: YouTubeVideoItem[] = [];
  const entryRe = /<entry\b[\s\S]*?<\/entry>/gi;
  let m: RegExpExecArray | null;

  while ((m = entryRe.exec(xml)) !== null && videos.length < 24) {
    const block = m[0];
    const videoId = tagText(block, 'yt:videoId');
    const title = tagText(block, 'title');
    if (!videoId || !title) continue;
    const channelId = tagText(block, 'yt:channelId');
    const published = tagText(block, 'published');
    const thumbMatch = /<media:thumbnail[^>]*url=["']([^"']+)["']/i.exec(block);
    const viewsMatch = /<media:statistics[^>]*views=["'](\d+)["']/i.exec(block);
    videos.push({
      videoId,
      title,
      channelId,
      channelName,
      published,
      thumbnail: thumbMatch ? decodeXml(thumbMatch[1]) : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      views: viewsMatch ? Number(viewsMatch[1]) : undefined,
    });
  }

  return { channelName, videos };
}
