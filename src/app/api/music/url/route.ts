import { NextResponse } from 'next/server';
import { parseLrc, sanitizeMusicFilename } from '@/lib/music-providers';
import { checkUpstreamAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const METING_NODES = [
  'https://api.i-meto.com/meting/api',
  'https://api.injahow.cn/meting/',
];

async function resolveFinalAudioUrl(candidateUrl: string): Promise<string | null> {
  const verdict = await checkUpstreamAllowed(candidateUrl);
  if (!verdict.ok) return null;
  try {
    const res = await fetch(candidateUrl, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok && res.url && /^https?:\/\//.test(res.url)) {
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('text/html') && !ct.includes('application/json')) {
        return res.url;
      }
    }
  } catch {
    // 某些音频 CDN 拒绝 HEAD，直接返回原链尝试 GET
  }
  return candidateUrl;
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const id = (sp.get('id') || '').trim();
  const source = (sp.get('source') || 'netease').trim();
  const playUrlParam = (sp.get('playUrl') || '').trim();
  const lrcUrlParam = (sp.get('lrcUrl') || '').trim();
  const titleParam = (sp.get('title') || '').trim();
  const artistParam = (sp.get('artist') || '').trim();
  const isStream = sp.get('stream') === '1';
  const isDownload = sp.get('download') === '1';
  const filenameParam = (sp.get('filename') || 'music').trim();

  // 组装候选音频 URL 列表（专辑曲目若只有 Apple 试听链，优先用歌名+歌手从 Meting 匹配完整版与歌词）
  const candidates: string[] = [];
  let matchedLrcUrl = lrcUrlParam;
  const isPreviewOnly = /itunes\.apple\.com|mzstatic\.com/i.test(playUrlParam);

  if (isPreviewOnly && titleParam) {
    try {
      const q = `${titleParam} ${artistParam}`.trim();
      const sRes = await fetch(
        `https://api.i-meto.com/meting/api?server=netease&type=search&id=${encodeURIComponent(q)}`,
        { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(5000) }
      );
      if (sRes.ok) {
        const rows = (await sRes.json()) as Array<{ title?: string; name?: string; url?: string; lrc?: string }>;
        const hit = Array.isArray(rows)
          ? rows.find((r) => r?.url && (r.title || r.name || '').toLowerCase().includes(titleParam.toLowerCase())) ?? rows[0]
          : null;
        if (hit?.url) {
          candidates.push(hit.url);
          if (hit.lrc && !matchedLrcUrl) matchedLrcUrl = hit.lrc;
        }
      }
    } catch { /* 忽略，回退试听链 */ }
  }

  if (playUrlParam && /^https?:\/\//.test(playUrlParam)) {
    candidates.push(playUrlParam);
  }
  if (id && !isPreviewOnly) {
    for (const node of METING_NODES) {
      const sep = node.includes('?') ? '&' : '?';
      candidates.push(`${node}${sep}server=${encodeURIComponent(source)}&type=url&id=${encodeURIComponent(id)}`);
    }
  }

  if (candidates.length === 0) {
    return NextResponse.json({ error: '缺少音频地址或歌曲 ID' }, { status: 400 });
  }

  // 服务端流式播放 / 下载转发（彻底避免浏览器跨域、Referer 拦截与 HTTP 混合内容）
  if (isStream || isDownload) {
    for (const rawTarget of candidates) {
      const verdict = await checkUpstreamAllowed(rawTarget);
      if (!verdict.ok) continue;
      try {
        const range = req.headers.get('range');
        const audioRes = await fetch(rawTarget, {
          headers: {
            'User-Agent': UA,
            ...(range ? { Range: range } : {}),
          },
          redirect: 'follow',
          signal: req.signal,
        });
        if (!audioRes.ok || !audioRes.body) continue;
        const ct = audioRes.headers.get('content-type') || 'audio/mpeg';
        if (ct.includes('text/html') || ct.includes('application/json')) continue;

        const ext =
          /flac/i.test(ct) || /\.flac(\?|$)/i.test(audioRes.url)
            ? 'flac'
            : /m4a|mp4|aac/i.test(ct) || /\.m4a(\?|$)/i.test(audioRes.url)
              ? 'm4a'
              : 'mp3';
        const headers: Record<string, string> = {
          'Content-Type': ct,
          'Accept-Ranges': 'bytes',
        };
        const cl = audioRes.headers.get('content-length');
        if (cl) headers['Content-Length'] = cl;
        const cr = audioRes.headers.get('content-range');
        if (cr) headers['Content-Range'] = cr;
        if (isDownload) {
          const safeName = `${sanitizeMusicFilename(filenameParam)}.${ext}`;
          headers['Content-Disposition'] = `attachment; filename="music.${ext}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
        }
        return new NextResponse(audioRes.body, {
          status: audioRes.status,
          headers,
        });
      } catch {
        // 自动切换下一个节点
      }
    }
    return NextResponse.json({ error: '该曲目暂不可播（可能受版权限制），请换一首或切换其他平台' }, { status: 404 });
  }

  // 元数据解析模式：返回本站同源流式播放地址 + LRC 同步歌词
  let okCandidate = '';
  for (const c of candidates) {
    const resolved = await resolveFinalAudioUrl(c);
    if (resolved) {
      okCandidate = c;
      break;
    }
  }
  if (!okCandidate) {
    return NextResponse.json({ error: '暂未获取到可播音频流' }, { status: 404 });
  }

  // 拉取 LRC 同步歌词（Meting -> 网易云直连歌曲歌词 -> 备选 Meting 节点 -> 按歌名搜索兜底）
  let lyrics: Array<{ time: number; text: string }> = [];
  const tryParseLrcText = (raw: string) => {
    const parsed = parseLrc(raw);
    if (parsed.length > 0) {
      lyrics = parsed;
      return true;
    }
    return false;
  };

  const lrcTargets = [
    ...(matchedLrcUrl && /^https?:\/\//.test(matchedLrcUrl) ? [matchedLrcUrl] : []),
    ...(id && !isPreviewOnly
      ? [
          `https://api.i-meto.com/meting/api?server=${encodeURIComponent(source)}&type=lrc&id=${encodeURIComponent(id)}`,
          `https://api.injahow.cn/meting/?server=${encodeURIComponent(source)}&type=lrc&id=${encodeURIComponent(id)}`,
        ]
      : []),
  ];

  // 若为网易云歌曲且有有效 ID，优先尝试官方直连歌词接口（速度最快、命中率最高）
  if (source === 'netease' && /^\d+$/.test(id) && !isPreviewOnly) {
    try {
      const r = await fetch(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`, {
        headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
        signal: AbortSignal.timeout(4500),
      });
      if (r.ok) {
        const j = (await r.json()) as { lrc?: { lyric?: string } };
        if (j?.lrc?.lyric) tryParseLrcText(j.lrc.lyric);
      }
    } catch { /* 继续走 Meting 兜底 */ }
  }

  if (lyrics.length === 0) {
    for (const lu of lrcTargets) {
      const verdict = await checkUpstreamAllowed(lu);
      if (!verdict.ok) continue;
      try {
        const r = await fetch(lu, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(5000) });
        if (r.ok) {
          const text = await r.text();
          if (tryParseLrcText(text)) break;
        }
      } catch { /* 忽略 */ }
    }
  }

  // 仍无歌词时（如 QQ/酷我部分源或 Apple 试听曲目），按歌名+歌手向网易云检索同名歌曲 ID 再取 LRC
  if (lyrics.length === 0 && titleParam) {
    try {
      const q = `${titleParam} ${artistParam}`.trim();
      const sRes = await fetch(
        `https://music.163.com/api/search/get?s=${encodeURIComponent(q)}&type=1&limit=3`,
        { headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' }, signal: AbortSignal.timeout(4500) }
      );
      if (sRes.ok) {
        const sJson = (await sRes.json()) as { result?: { songs?: Array<{ id?: number }> } };
        const matchedId = sJson?.result?.songs?.[0]?.id;
        if (matchedId) {
          const lRes = await fetch(`https://music.163.com/api/song/lyric?id=${matchedId}&lv=1&kv=1&tv=-1`, {
            headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
            signal: AbortSignal.timeout(4500),
          });
          if (lRes.ok) {
            const j = (await lRes.json()) as { lrc?: { lyric?: string } };
            if (j?.lrc?.lyric) tryParseLrcText(j.lrc.lyric);
          }
        }
      }
    } catch { /* 忽略 */ }
  }

  const streamParams = new URLSearchParams({
    id,
    source,
    stream: '1',
    playUrl: okCandidate,
  });

  return NextResponse.json({
    url: `/api/music/url?${streamParams.toString()}`,
    br: 'HQ',
    lyrics,
  });
}
