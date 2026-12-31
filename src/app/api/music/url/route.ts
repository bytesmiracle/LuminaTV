import { NextResponse } from 'next/server';
import { hardenProxyHeaders } from '@/lib/proxy-safety';
import { guardRequest } from '@/lib/api-guard';
import { fetchWithSafeRedirects, getCache, setCache } from '@/lib/fetch-utils';
import { fetchNeteaseSongFees, isKnownTrialAudioUrl, isTrialFee } from '@/lib/music-filter';
import { getMetingNodes } from '@/lib/music-nodes';
import { parseLrc, sanitizeMusicFilename } from '@/lib/music-providers';
import { checkUpstreamAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isBilibiliHost(url: string): boolean {
  try {
    return /(?:bilivideo|bilibili|hdslb)\.(?:com|cn)$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function buildUpstreamHeaders(url: string, extra?: Record<string, string>): Record<string, string> {
  return {
    'User-Agent': UA,
    ...(isBilibiliHost(url) ? { Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' } : {}),
    ...extra,
  };
}

/** 解析 B 站音乐区视频/音频的纯 DASH 音频直链 (.m4a/.m4s)，无视频带宽开销 */
async function resolveBilibiliAudio(
  rawId: string,
  br: string
): Promise<{ urls: string[]; qualityLabel: string; cover?: string } | null> {
  const parts = rawId.split(':');
  const bvid = parts[0]?.trim();
  let cid = parts[1]?.trim() || '';
  if (!bvid) return null;

  let cover: string | undefined;
  if (!cid) {
    try {
      const vr = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, {
        headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
        signal: AbortSignal.timeout(5500),
      });
      if (vr.ok) {
        const vj = (await vr.json()) as { code?: number; data?: { cid?: number; pic?: string } };
        if (vj?.code === 0 && vj.data?.cid) {
          cid = String(vj.data.cid);
          if (vj.data.pic) cover = vj.data.pic.replace(/^http:\/\//i, 'https://');
        }
      }
    } catch { /* 忽略 */ }
  }
  if (!cid) return null;

  try {
    const pr = await fetch(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&fnval=16`,
      {
        headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Accept: 'application/json' },
        signal: AbortSignal.timeout(6500),
      }
    );
    if (!pr.ok) return null;
    const pj = (await pr.json()) as {
      code?: number;
      data?: {
        dash?: {
          audio?: Array<{ id?: number; bandwidth?: number; baseUrl?: string; base_url?: string; backupUrl?: string[]; backup_url?: string[] }>;
        };
      };
    };
    const audios = (pj?.data?.dash?.audio ?? [])
      .map((a) => ({
        bandwidth: Number(a.bandwidth || 0),
        url: String(a.baseUrl || a.base_url || '').trim(),
        backups: (a.backupUrl || a.backup_url || []).filter((u) => /^https?:\/\//.test(u)),
      }))
      .filter((a) => /^https?:\/\//.test(a.url))
      .sort((a, b) => a.bandwidth - b.bandwidth);

    if (audios.length === 0) return null;
    const picked =
      br === '128'
        ? audios.find((a) => a.bandwidth > 80_000) ?? audios[0]
        : audios[audios.length - 1];
    return {
      urls: [picked.url, ...picked.backups],
      qualityLabel: br === '128' ? 'B站 128K AAC' : 'B站 Hi-Res AAC',
      cover,
    };
  } catch {
    return null;
  }
}

/** 按歌名与歌手在 B 站音乐区检索并解析纯音频流（跨平台版权曲免配置兜底） */
async function resolveBilibiliByQuery(
  title: string,
  artist: string,
  br: string
): Promise<{ urls: string[]; qualityLabel: string; cover?: string } | null> {
  const cleanTitle = title.trim();
  if (!cleanTitle) return null;
  const keyword = `${cleanTitle} ${artist.split(/[/、,&]/)[0]?.trim() || ''}`.trim();
  try {
    const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&tids=3&page=1`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: 'https://search.bilibili.com/',
        Cookie: 'buvid3=luminatv-12345678-music-search-infoc;',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      code?: number;
      data?: {
        result?: Array<{
          bvid?: string;
          title?: string;
          duration?: string;
        }>;
      };
    };
    const rows = (json?.data?.result ?? []).filter((r) => r && r.bvid);
    if (rows.length === 0) return null;

    // 优先挑选时长 1.5~8 分钟、标题含歌名且非纯伴奏/翻唱合集的条目
    const lowerTitle = cleanTitle.toLowerCase();
    const scoreRow = (r: { title?: string; duration?: string }): number => {
      const t = String(r.title || '').replace(/<[^>]+>/g, '').toLowerCase();
      let score = 0;
      if (t.includes(lowerTitle)) score += 10;
      if (/纯享|无损|hi-res|歌词|mv|官方|原唱|完整版/.test(t)) score += 3;
      if (/伴奏|教学|合集|串烧|reaction|解说|翻弹/.test(t)) score -= 8;
      const m = String(r.duration || '').match(/^(\d+):(\d+)$/);
      if (m) {
        const secs = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
        if (secs >= 90 && secs <= 480) score += 5;
        else if (secs > 600 || secs < 60) score -= 6;
      }
      return score;
    };

    const sorted = [...rows].sort((a, b) => scoreRow(b) - scoreRow(a)).slice(0, 3);
    for (const row of sorted) {
      if (!row.bvid) continue;
      const hit = await resolveBilibiliAudio(row.bvid, br);
      if (hit?.urls?.length) return hit;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveFinalAudioUrl(candidateUrl: string, allowShortTrack = false): Promise<string | null> {
  if (isKnownTrialAudioUrl(candidateUrl)) return null;
  const verdict = await checkUpstreamAllowed(candidateUrl);
  if (!verdict.ok) return null;
  try {
    const { res, finalUrl } = await fetchWithSafeRedirects(candidateUrl, {
      method: 'HEAD',
      headers: buildUpstreamHeaders(candidateUrl),
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 403 || res.status >= 500) return null;
    if (res.ok && finalUrl && /^https?:\/\//.test(finalUrl)) {
      if (isKnownTrialAudioUrl(finalUrl)) return null;
      const cl = parseInt(res.headers.get('content-length') || '0', 10);
      if (!allowShortTrack && cl > 0 && cl < 650_000) return null;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
        return null;
      }
      return finalUrl;
    }
    if (res.status === 405) return candidateUrl;
    return null;
  } catch {
    // 某些音频 CDN 拒绝 HEAD，回退给后续流转发再做最终字节判定
    return candidateUrl;
  }
}

export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const sp = new URL(req.url).searchParams;
  const id = (sp.get('id') || '').trim();
  const source = (sp.get('source') || 'netease').trim();
  const brParam = (sp.get('br') || '320').trim();
  const playUrlParam = (sp.get('playUrl') || '').trim();
  const lrcUrlParam = (sp.get('lrcUrl') || '').trim();
  const titleParam = (sp.get('title') || '').trim();
  const artistParam = (sp.get('artist') || '').trim();
  const isStream = sp.get('stream') === '1';
  const isDownload = sp.get('download') === '1';
  const filenameParam = (sp.get('filename') || 'music').trim();
  const isLxResolved = sp.get('lxResolved') === '1';
  const isRoyaltyFreeAudio =
    sp.get('allowShort') === '1' || /(?:^|\.)mixkit\.co$/i.test((() => { try { return new URL(playUrlParam).hostname; } catch { return ''; } })());
  let allowShortTrack =
    source === 'bilibili' || source === 'audius' || source === 'radio' || isLxResolved || isRoyaltyFreeAudio;

  // 组装候选音频 URL 列表（按平台路由真实可用解析链路）
  const candidates: string[] = [];
  let matchedLrcUrl = lrcUrlParam;
  let resolvedCover: string | undefined;
  let resolvedQuality = 'HQ';
  const isPreviewOnly = isKnownTrialAudioUrl(playUrlParam);
  let neteaseBlockedTrial = false;

  // 元数据解析模式优先命中服务端短时缓存（同一首歌二次点播 / 切回 / 预热命中 <5ms 秒开）
  const resolveCacheKey =
    !isStream && !isDownload && !isLxResolved && (id || titleParam)
      ? `music-url-resolve-v1:${source}:${id}:${brParam}:${titleParam.toLowerCase()}`
      : '';
  if (resolveCacheKey) {
    const cachedResolved = getCache<{
      url: string;
      br: string;
      coverUrl?: string;
      lyrics: Array<{ time: number; text: string }>;
    }>(resolveCacheKey);
    if (cachedResolved) {
      return NextResponse.json(cachedResolved);
    }
  }

  // 并发提前拉取 LRC 同步歌词（与音频解析并行执行，省去 1.5~2.5 秒串行等待）
  const prefetchLyricsPromise: Promise<Array<{ time: number; text: string }>> =
    !isStream && !isDownload && source !== 'audius' && source !== 'radio'
      ? (async () => {
          if (source === 'netease' && /^\d+$/.test(id) && !isPreviewOnly) {
            try {
              const r = await fetch(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`, {
                headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
                signal: AbortSignal.timeout(3500),
              });
              if (r.ok) {
                const j = (await r.json()) as { lrc?: { lyric?: string } };
                if (j?.lrc?.lyric) {
                  const parsed = parseLrc(j.lrc.lyric);
                  if (parsed.length > 0) return parsed;
                }
              }
            } catch { /* 继续走歌名兜底 */ }
          }
          if (titleParam) {
            try {
              const q = `${titleParam} ${artistParam}`.trim();
              const sRes = await fetch(
                `https://music.163.com/api/search/get?s=${encodeURIComponent(q)}&type=1&limit=3`,
                { headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' }, signal: AbortSignal.timeout(2500) }
              );
              if (sRes.ok) {
                const sJson = (await sRes.json()) as { result?: { songs?: Array<{ id?: number }> } };
                const matchedId = sJson?.result?.songs?.[0]?.id;
                if (matchedId) {
                  const lRes = await fetch(`https://music.163.com/api/song/lyric?id=${matchedId}&lv=1&kv=1&tv=-1`, {
                    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
                    signal: AbortSignal.timeout(2500),
                  });
                  if (lRes.ok) {
                    const j = (await lRes.json()) as { lrc?: { lyric?: string } };
                    if (j?.lrc?.lyric) {
                      const parsed = parseLrc(j.lrc.lyric);
                      if (parsed.length > 0) return parsed;
                    }
                  }
                }
              }
            } catch { /* 忽略 */ }
          }
          return [];
        })()
      : Promise.resolve([]);

  if (isLxResolved && playUrlParam && /^https?:\/\//.test(playUrlParam) && !isPreviewOnly) {
    candidates.push(playUrlParam);
    resolvedQuality = brParam === '999' ? '洛雪无损' : brParam === '320' ? '洛雪 320K' : '洛雪 128K';
  }

  if (!isLxResolved && source === 'netease' && /^\d+$/.test(id) && !isPreviewOnly) {
    const fees = await fetchNeteaseSongFees([id]);
    const info = fees.get(id);
    if (info && isTrialFee(info.fee)) {
      neteaseBlockedTrial = true;
    }
  }

  // 0) B 站音乐区 / Audius 开放曲库直解析
  let freshDirectStream = false;
  if (source === 'bilibili' && !playUrlParam) {
    const biliHit = await resolveBilibiliAudio(id, brParam);
    if (biliHit?.urls?.length) {
      candidates.push(...biliHit.urls);
      resolvedQuality = biliHit.qualityLabel;
      if (biliHit.cover) resolvedCover = biliHit.cover;
      freshDirectStream = true;
    }
  } else if (source === 'audius' && !playUrlParam && id) {
    candidates.push(`https://api.audius.co/v1/tracks/${encodeURIComponent(id)}/stream?app_name=LuminaTV`);
    resolvedQuality = 'Audius MP3';
    freshDirectStream = true;
  }

  // 1) 跨平台曲目（如 QQ 抖音热歌榜）或网易云 30 秒 VIP 试听：先尝试网易云全曲，再自动兜底 B 站音乐区纯音频
  const needsCrossPlatformFallback =
    !isLxResolved &&
    !playUrlParam &&
    source !== 'netease' &&
    source !== 'bilibili' &&
    source !== 'audius' &&
    source !== 'radio';

  if (!isLxResolved && (isPreviewOnly || neteaseBlockedTrial || needsCrossPlatformFallback) && titleParam) {
    // 双通道并发竞速：同时查网易云免费全曲 + B 站音乐区 Hi-Res 纯音频，大幅压缩等待耗时
    const metingPrimary = getMetingNodes()[0] || 'https://api.injahow.cn/meting/';
    const sep = metingPrimary.includes('?') ? '&' : '?';
    const neteaseSearchTask = (async (): Promise<{ url: string; lrc?: string } | null> => {
      try {
        const q = `${titleParam} ${artistParam}`.trim();
        const sRes = await fetch(
          `${metingPrimary}${sep}server=netease&type=search&id=${encodeURIComponent(q)}`,
          { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(3800) }
        );
        if (!sRes.ok) return null;
        const rows = (await sRes.json()) as Array<{ title?: string; name?: string; url?: string; lrc?: string }>;
        const matchedIds: string[] = [];
        for (const r of Array.isArray(rows) ? rows : []) {
          if (!r?.url) continue;
          try {
            const rid = new URL(r.url).searchParams.get('id');
            if (rid && /^\d+$/.test(rid)) matchedIds.push(rid);
          } catch { /* 忽略 */ }
        }
        const feeMap = matchedIds.length > 0 ? await fetchNeteaseSongFees(matchedIds) : new Map();
        const validRows = (Array.isArray(rows) ? rows : []).filter((r) => {
          if (!r?.url || isKnownTrialAudioUrl(r.url)) return false;
          try {
            const rid = new URL(r.url).searchParams.get('id');
            if (rid && feeMap.has(rid) && isTrialFee(feeMap.get(rid)?.fee)) return false;
          } catch { /* 忽略 */ }
          return true;
        });
        const hit =
          validRows.find((r) => (r.title || r.name || '').toLowerCase().includes(titleParam.toLowerCase())) ??
          validRows[0];
        return hit?.url ? { url: hit.url, lrc: hit.lrc } : null;
      } catch {
        return null;
      }
    })();

    const [neteaseHit, biliFallback] = await Promise.all([
      neteaseSearchTask,
      resolveBilibiliByQuery(titleParam, artistParam, brParam),
    ]);

    if (neteaseHit?.url) {
      candidates.push(neteaseHit.url);
      if (neteaseHit.lrc && !matchedLrcUrl) matchedLrcUrl = neteaseHit.lrc;
    }
    if (biliFallback?.urls?.length) {
      candidates.push(...biliFallback.urls);
      if (!neteaseHit?.url) {
        resolvedQuality = biliFallback.qualityLabel;
        if (biliFallback.cover) resolvedCover = biliFallback.cover;
        freshDirectStream = true;
        allowShortTrack = true;
      }
    }
  }

  if (playUrlParam && /^https?:\/\//.test(playUrlParam) && !isPreviewOnly && !neteaseBlockedTrial && !isLxResolved) {
    candidates.push(playUrlParam);
  }
  if (id && !isPreviewOnly && !neteaseBlockedTrial && source === 'netease') {
    for (const node of getMetingNodes()) {
      const sep = node.includes('?') ? '&' : '?';
      candidates.push(`${node}${sep}server=${encodeURIComponent(source)}&type=url&id=${encodeURIComponent(id)}`);
    }
  }

  if (candidates.length === 0) {
    return NextResponse.json(
      { error: neteaseBlockedTrial || isPreviewOnly ? '该曲目仅含 30 秒试听片段，已自动剔除' : '缺少音频地址或歌曲 ID' },
      { status: neteaseBlockedTrial || isPreviewOnly ? 404 : 400 }
    );
  }

  // 服务端流式播放 / 下载转发（彻底避免浏览器跨域、Referer 拦截与 HTTP 混合内容）
  if (isStream || isDownload) {
    const streamPool = [...candidates];
    let triedBiliRescue = false;
    for (let i = 0; i < streamPool.length; i += 1) {
      const rawTarget = streamPool[i];
      if (isKnownTrialAudioUrl(rawTarget)) continue;
      const verdict = await checkUpstreamAllowed(rawTarget);
      if (!verdict.ok) continue;
      try {
        const range = req.headers.get('range');
        const { res: audioRes, finalUrl } = await fetchWithSafeRedirects(rawTarget, {
          headers: buildUpstreamHeaders(rawTarget, range ? { Range: range } : undefined),
          signal: req.signal,
        });
        if (!audioRes.ok || !audioRes.body) continue;
        if (isKnownTrialAudioUrl(finalUrl)) continue;
        let ct = audioRes.headers.get('content-type') || 'audio/mpeg';
        if (ct.includes('text/html') || ct.includes('application/json')) continue;
        if (!range && !allowShortTrack && !isBilibiliHost(rawTarget) && !isBilibiliHost(finalUrl)) {
          const clNum = parseInt(audioRes.headers.get('content-length') || '0', 10);
          if (clNum > 0 && clNum < 650_000) continue;
        }
        if (source === 'bilibili' || isBilibiliHost(rawTarget) || isBilibiliHost(finalUrl)) {
          if (ct.includes('video/mp4') || ct.includes('octet-stream')) ct = 'audio/mp4';
        }

        const ext =
          /flac/i.test(ct) || /\.flac(\?|$)/i.test(finalUrl)
            ? 'flac'
            : /m4a|mp4|aac/i.test(ct) || /\.m4[as](\?|$)/i.test(finalUrl)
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
          headers: hardenProxyHeaders(new Headers(headers)),
        });
      } catch {
        // 自动切换下一个节点
      }
      // 常规节点全失败（如网易云无版权下架曲）时，自动追加 B 站音乐区纯音频抢救下载/播放
      if (i === streamPool.length - 1 && !triedBiliRescue && !isLxResolved && titleParam) {
        triedBiliRescue = true;
        const biliRescue = await resolveBilibiliByQuery(titleParam, artistParam, brParam);
        if (biliRescue?.urls?.length) {
          streamPool.push(...biliRescue.urls);
        }
      }
    }
    return NextResponse.json({ error: '该曲目暂不可播（可能受版权限制），请换一首或切换其他平台' }, { status: 404 });
  }

  // 元数据解析模式：对 Audius / B站新鲜签名流免重复 HEAD 探活（节省 2-4 秒冷启动延迟）
  let okCandidate = '';
  if (freshDirectStream && candidates.length > 0) {
    okCandidate = candidates[0];
  } else {
    for (const c of candidates) {
      const resolved = await resolveFinalAudioUrl(c, allowShortTrack);
      if (resolved) {
        okCandidate = c;
        break;
      }
    }
  }
  // 网易云无版权下架曲（fee=0 但各 Meting 节点返回空/404）：自动走 B 站音乐区全曲兜底
  if (!okCandidate && !isLxResolved && titleParam) {
    const biliRescue = await resolveBilibiliByQuery(titleParam, artistParam, brParam);
    if (biliRescue?.urls?.length) {
      okCandidate = biliRescue.urls[0];
      resolvedQuality = biliRescue.qualityLabel;
      if (biliRescue.cover) resolvedCover = biliRescue.cover;
    }
  }
  if (!okCandidate) {
    return NextResponse.json({ error: '暂未获取到可播音频流' }, { status: 404 });
  }

  // 汇合已并发预拉取的 LRC 同步歌词（若未命中再走 Meting LRC 兜底）
  let lyrics: Array<{ time: number; text: string }> = await prefetchLyricsPromise;
  const tryParseLrcText = (raw: string) => {
    const parsed = parseLrc(raw);
    if (parsed.length > 0) {
      lyrics = parsed;
      return true;
    }
    return false;
  };

  if (lyrics.length === 0 && source !== 'audius' && source !== 'radio') {
    const lrcTargets = [
      ...(matchedLrcUrl && /^https?:\/\//.test(matchedLrcUrl) ? [matchedLrcUrl] : []),
      ...(id && !isPreviewOnly && source === 'netease'
        ? getMetingNodes().map((node) => {
            const sep = node.includes('?') ? '&' : '?';
            return `${node}${sep}server=${encodeURIComponent(source)}&type=lrc&id=${encodeURIComponent(id)}`;
          })
        : []),
    ];

    for (const lu of lrcTargets) {
      const verdict = await checkUpstreamAllowed(lu);
      if (!verdict.ok) continue;
      try {
        const { res: r } = await fetchWithSafeRedirects(lu, {
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(3000),
        });
        if (r.ok) {
          const text = await r.text();
          if (tryParseLrcText(text)) break;
        }
      } catch { /* 忽略 */ }
    }
  }

  const streamParams = new URLSearchParams({
    id,
    source,
    stream: '1',
    playUrl: okCandidate,
    ...(isLxResolved ? { lxResolved: '1' } : {}),
  });

  const payload = {
    url: `/api/music/url?${streamParams.toString()}`,
    br: resolvedQuality,
    ...(resolvedCover ? { coverUrl: resolvedCover } : {}),
    lyrics,
  };
  if (resolveCacheKey) {
    // B 站签名音频流缓存 8 分钟，普通音频流缓存 15 分钟
    const ttlMs = isBilibiliHost(okCandidate) ? 8 * 60 * 1000 : 15 * 60 * 1000;
    setCache(resolveCacheKey, payload, ttlMs);
  }
  return NextResponse.json(payload);
}
