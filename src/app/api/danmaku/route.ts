import { NextResponse } from 'next/server';
import { getCache, setCache } from '@/lib/fetch-utils';
import type { DanmakuComment } from '@/lib/types';

export type { DanmakuComment };
export const runtime = 'nodejs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BILI_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
  Cookie: 'buvid3=infoc',
  Accept: 'application/json, text/plain, */*',
};

function cleanTitle(raw: string): string {
  return raw
    .replace(/[\[(（【][^\]\)）】]*(?:4k|1080p|720p|hd|bd|ts|tc|蓝光|超清|高清|国语|中字|粤语|未删减|完整版)[^\]\)）】]*[\])）】]/gi, '')
    .replace(/第\s*\d+\s*[季部]/g, '')
    .trim();
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseBiliXml(xml: string): DanmakuComment[] {
  const list: DanmakuComment[] = [];
  const re = /<d\s+p="([^"]+)">([\s\S]*?)<\/d>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1].split(',');
    const time = parseFloat(attrs[0] || '0');
    const dmType = parseInt(attrs[1] || '1', 10);
    const colorInt = parseInt(attrs[3] || '16777215', 10);
    const rawText = decodeXmlEntities(m[2] || '').replace(/[\r\n]+/g, ' ').trim();
    if (!Number.isFinite(time) || time < 0 || !rawText || rawText.length > 80) continue;
    const hex = Number.isFinite(colorInt) ? `#${(colorInt & 0xffffff).toString(16).padStart(6, '0')}` : '#ffffff';
    list.push({
      time: Math.round(time * 10) / 10,
      text: rawText,
      color: hex === '#000000' ? '#ffffff' : hex,
      mode: dmType === 5 ? 1 : 0,
    });
  }
  return list.sort((a, b) => a.time - b.time).slice(0, 1500);
}

async function resolveBiliCid(title: string, ep: number): Promise<{ cid: number; label: string } | null> {
  // 1) 并行检索番剧与影视 PGC 库（命中动漫/影视/纪录片官方分集，比串行省 5s+ 等待）
  const pgcResults = await Promise.allSettled(
    (['media_bangumi', 'media_ft'] as const).map(async (searchType) => {
      const res = await fetch(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=${searchType}&keyword=${encodeURIComponent(title)}`,
        { headers: BILI_HEADERS, signal: AbortSignal.timeout(5500) }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as { data?: { result?: Array<{ season_id?: number; title?: string }> } };
      const sid = json?.data?.result?.[0]?.season_id;
      if (!sid) return null;

      const sRes = await fetch(`https://api.bilibili.com/pgc/view/web/season?season_id=${sid}`, {
        headers: BILI_HEADERS,
        signal: AbortSignal.timeout(5500),
      });
      if (!sRes.ok) return null;
      const sJson = (await sRes.json()) as {
        result?: {
          title?: string;
          episodes?: Array<{ cid?: number; title?: string }>;
        };
      };
      const eps = sJson?.result?.episodes ?? [];
      if (eps.length === 0) return null;
      const picked = eps[Math.max(0, Math.min(ep - 1, eps.length - 1))] ?? eps[0];
      if (!picked?.cid) return null;
      return {
        cid: picked.cid,
        label: `${(sJson?.result?.title || title).replace(/<[^>]+>/g, '')}${eps.length > 1 ? ` · 第${Math.min(ep, eps.length)}集` : ''}`,
      };
    })
  );
  for (const r of pgcResults) {
    if (r.status === 'fulfilled' && r.value) return r.value;
  }

  // 2) 回退普通视频检索（热门电影解说 / 剧集 / 综艺片段弹幕）
  try {
    const q = ep > 1 ? `${title} 第${ep}集` : title;
    const vRes = await fetch(
      `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(q)}`,
      { headers: BILI_HEADERS, signal: AbortSignal.timeout(5500) }
    );
    if (!vRes.ok) return null;
    const vJson = (await vRes.json()) as {
      data?: { result?: Array<{ aid?: number; title?: string }> };
    };
    const aid = vJson?.data?.result?.[0]?.aid;
    if (!aid) return null;

    const pRes = await fetch(`https://api.bilibili.com/x/player/pagelist?aid=${aid}`, {
      headers: BILI_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    if (!pRes.ok) return null;
    const pJson = (await pRes.json()) as { data?: Array<{ cid?: number }> };
    const cid = pJson?.data?.[0]?.cid;
    if (cid) {
      return { cid, label: String(vJson?.data?.result?.[0]?.title || title).replace(/<[^>]+>/g, '') };
    }
  } catch { /* 忽略 */ }

  return null;
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const rawTitle = (sp.get('title') || '').trim();
  const ep = Math.max(1, Math.floor(Number(sp.get('ep')) || 1));

  const title = cleanTitle(rawTitle);
  if (!title) {
    return NextResponse.json({ comments: [] });
  }

  const cacheKey = `danmaku-v1:${title}:${ep}`;
  const cached = getCache<{ comments: DanmakuComment[]; sourceLabel?: string }>(cacheKey);
  if (cached) {
    return NextResponse.json(cached);
  }

  const resolved = await resolveBiliCid(title, ep);
  if (!resolved) {
    return NextResponse.json({ comments: [] });
  }

  try {
    const xmlRes = await fetch(`https://comment.bilibili.com/${resolved.cid}.xml`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(6000),
    });
    if (!xmlRes.ok) {
      return NextResponse.json({ comments: [] });
    }
    const xml = await xmlRes.text();
    const comments = parseBiliXml(xml);
    const payload = { comments, sourceLabel: resolved.label };
    if (comments.length > 0) {
      setCache(cacheKey, payload, 30 * 60 * 1000);
    }
    return NextResponse.json(payload);
  } catch {
    return NextResponse.json({ comments: [] });
  }
}
