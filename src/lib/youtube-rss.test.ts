import { describe, expect, it } from 'vitest';
import { extractChannelIdFromInput, parseYouTubeAtomXml } from './youtube-rss';

describe('youtube-rss', () => {
  it('extracts UC channel id from raw id or channel URL', () => {
    expect(extractChannelIdFromInput('UCBJycsmduvYEL83R_U4JriQ')).toBe('UCBJycsmduvYEL83R_U4JriQ');
    expect(
      extractChannelIdFromInput('https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ/videos')
    ).toBe('UCBJycsmduvYEL83R_U4JriQ');
    expect(extractChannelIdFromInput('@mkbhd')).toBeNull();
  });

  it('parses YouTube Atom RSS XML entries cleanly', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
        <title>MKBHD</title>
        <entry>
          <yt:videoId>dQw4w9WgXcQ</yt:videoId>
          <yt:channelId>UCBJycsmduvYEL83R_U4JriQ</yt:channelId>
          <title>Smartphone Review 2026</title>
          <published>2026-12-20T14:00:00+00:00</published>
          <media:group>
            <media:thumbnail url="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" />
            <media:community><media:statistics views="1234567" /></media:community>
          </media:group>
        </entry>
      </feed>`;
    const res = parseYouTubeAtomXml(xml);
    expect(res.channelName).toBe('MKBHD');
    expect(res.videos).toHaveLength(1);
    expect(res.videos[0]).toMatchObject({
      videoId: 'dQw4w9WgXcQ',
      title: 'Smartphone Review 2026',
      views: 1234567,
    });
  });
});
