import { describe, expect, it } from 'vitest';
import { parsePodcastRssXml } from './podcast';

describe('parsePodcastRssXml', () => {
  it('parses standard podcast RSS items into playable MusicTracks', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
        <channel>
          <title><![CDATA[硅谷101]]></title>
          <itunes:author>硅谷101</itunes:author>
          <itunes:image href="https://cdn.example.com/cover.jpg" />
          <item>
            <title><![CDATA[E180: AI Agent 实战观察]]></title>
            <enclosure url="https://cdn.example.com/e180.mp3" type="audio/mpeg" length="123456" />
            <pubDate>Mon, 20 Dec 2026 08:00:00 GMT</pubDate>
          </item>
          <item>
            <title>无效条目（无音频）</title>
          </item>
        </channel>
      </rss>`;
    const parsed = parsePodcastRssXml(xml, { feedId: 'sv101' });
    expect(parsed.title).toBe('硅谷101');
    expect(parsed.coverUrl).toBe('https://cdn.example.com/cover.jpg');
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0]).toMatchObject({
      name: 'E180: AI Agent 实战观察',
      artist: '硅谷101',
      source: 'podcast',
      directUrl: 'https://cdn.example.com/e180.mp3',
      coverUrl: 'https://cdn.example.com/cover.jpg',
      isRadio: false,
    });
  });
});
