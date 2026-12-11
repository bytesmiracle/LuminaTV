import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { isAdultSourceConfig } from '@/lib/adult-filter';
import { fetchWithSafeRedirects, getCache, setCache } from '@/lib/fetch-utils';
import type { ShortFeedItem, ShortSourceVariant } from '@/lib/types';

export type { ShortFeedItem };
export const runtime = 'nodejs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ADULT_BLOCK_RE =
  /伦理|倫理|福利|色情|成人|情色|里番|写真|三级|午夜|无码|有码|av解说|\bav\b|探花|网曝|主播视讯|主播秀色|国产主播|国产专区|国产自拍|反差|母狗|偷拍|乱伦|人妻|熟女|少妇|丝袜|调教|中出|内射|麻豆|糖心|91|黑料|萝莉|onlyfans|porn|xxx/i;

/** 严格排除点播里的常规长剧、电影、综艺、纪录片、体育与常规番剧，确保短剧大厅 100% 纯净 */
const NON_SHORT_DRAMA_RE =
  /国产剧|港台剧|香港剧|台湾剧|欧美剧|韩国剧|日本剧|海外剧|泰剧|连续剧|电视剧|电影|动作片|喜剧片|爱情片|科幻片|恐怖片|剧情片|战争片|纪录片|综艺|真人秀|体育|足球|篮球|解说|预告|演唱会|日韩动漫|欧美动漫|港台动漫|海外动漫/i;

/** 纯正短剧分类识别（真人短剧 + 2D/3D 漫剧） */
const LIVE_ACTION_DRAMA_RE =
  /短剧|微短剧|爽文|反转|女频|脑洞|现代都市|古装仙侠|年代穿越|逆袭|重生|战神|霸总|甜宠|萌宝|赘婿|神豪|复仇|情感短剧|都市短剧|古装短剧/i;
const ANCIENT_DRAMA_RE = /古装|仙侠|穿越|重生|玄幻|宫斗|年代|民国|修仙|武侠/i;
const URBAN_DRAMA_RE = /都市|甜宠|女频|恋爱|霸总|逆袭|战神|萌宝|赘婿|神豪|闪婚|职场|家庭|现代|爽文|反转/i;
const ANIME_2D3D_DRAMA_RE = /漫剧|动态漫|沙雕动画|沙雕漫|2d|3d|国漫短剧|动漫短剧|泡面番/i;
const ADULT_AI_DRAMA_CLASS_RE = /ai短剧|ai漫剧|ai动画|ai剧/i;
const ADULT_DRAMA_CLASS_RE = /短剧|剧情|传媒|麻豆|糖心|天美|果冻|蜜桃|精东|星空|大象|皇家|兔子|国产/i;

function matchShortDramaCategory(typeName: string, category: string): boolean {
  if (ADULT_BLOCK_RE.test(typeName)) return false;
  if (NON_SHORT_DRAMA_RE.test(typeName) && !/短剧|漫剧|动态漫|沙雕/i.test(typeName)) return false;

  if (category === 'anime2d3d') return ANIME_2D3D_DRAMA_RE.test(typeName);
  if (category === 'ancient') return LIVE_ACTION_DRAMA_RE.test(typeName) && ANCIENT_DRAMA_RE.test(typeName);
  if (category === 'urban') return LIVE_ACTION_DRAMA_RE.test(typeName) && URBAN_DRAMA_RE.test(typeName);
  if (category === 'liveaction') return LIVE_ACTION_DRAMA_RE.test(typeName) && !ANIME_2D3D_DRAMA_RE.test(typeName);

  // 'all'：只收录真人短剧 + 2D/3D 漫剧
  return LIVE_ACTION_DRAMA_RE.test(typeName) || ANIME_2D3D_DRAMA_RE.test(typeName);
}

function extractPlayableList(vodPlayUrl: string): string[] {
  if (!vodPlayUrl) return [];
  const groups = vodPlayUrl.split('$$$');
  let bestUrls: string[] = [];
  for (const g of groups) {
    const urls: string[] = [];
    for (const seg of g.split('#')) {
      const m = seg.match(/https?:\/\/[^\s$#]+?\.(?:m3u8|mp4)(?:\?[^\s$#]*)?/i);
      if (m) urls.push(m[0]);
    }
    if (urls.some((u) => /\.m3u8/i.test(u)) || urls.length > bestUrls.length) {
      bestUrls = urls;
    }
  }
  return bestUrls;
}

async function fetchJsonSafe(url: string, timeoutMs = 6000): Promise<Record<string, unknown> | null> {
  try {
    const verdict = await checkUpstreamAllowed(url);
    if (!verdict.ok) return null;
    const { res } = await fetchWithSafeRedirects(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function getSourceClasses(srcUrl: string): Promise<Array<{ type_id: string; type_name: string }>> {
  const cacheKey = `shorts-classes-v2:${srcUrl}`;
  const cached = getCache<Array<{ type_id: string; type_name: string }>>(cacheKey);
  if (cached) return cached;

  const sep = srcUrl.includes('?') ? '&' : '?';
  const listData = await fetchJsonSafe(`${srcUrl}${sep}ac=list`, 8000);
  const classes = Array.isArray(listData?.class)
    ? (listData.class as Array<{ type_id?: number | string; type_name?: string }>)
        .filter((c) => c.type_id != null && c.type_name)
        .map((c) => ({ type_id: String(c.type_id), type_name: String(c.type_name).trim() }))
    : [];
  if (classes.length > 0) {
    setCache(cacheKey, classes, 60 * 60 * 1000);
  }
  return classes;
}

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: {
    sources?: Array<{ key: string; name: string; url: string; isAdult?: boolean }>;
    category?: string;
    page?: number;
    allowAdult?: boolean;
    customFeedUrl?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }

  const category = (body.category || 'all').trim();
  const isAdultAiTab = category === 'adult_ai' && Boolean(body.allowAdult);
  const isAdultTab = (category === 'adult' || category === 'adult_ai') && Boolean(body.allowAdult);
  const page = Math.min(20, Math.max(1, Math.floor(Number(body.page) || 1)));
  const customFeedUrl = (body.customFeedUrl || '').trim();
  const srcSig = (body.sources || []).slice(0, 18).map((s) => s?.key || '').join(',');
  const feedCacheKey = `shorts-feed-v3:${category}:p${page}:${isAdultTab ? 1 : 0}:${srcSig}:${customFeedUrl}`;
  const cachedFeed = getCache<{ list: ShortFeedItem[]; hasMore: boolean; page: number }>(feedCacheKey);
  if (cachedFeed) {
    return NextResponse.json(cachedFeed);
  }

  const items: ShortFeedItem[] = [];

  // 1) 自定义短剧 JSON 源（仅第 1 页且非成人专区附加）
  if (page === 1 && !isAdultTab && customFeedUrl && /^https?:\/\//.test(customFeedUrl)) {
    const raw = await fetchJsonSafe(customFeedUrl, 7000);
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.list) ? raw.list : Array.isArray(raw?.data) ? raw.data : [];
    for (let i = 0; i < arr.length; i++) {
      const row = arr[i] as Record<string, unknown>;
      const videoUrl = String(row?.videoUrl || row?.url || row?.playUrl || '').trim();
      const title = String(row?.title || row?.name || `短剧 #${i + 1}`).trim();
      if (!/^https?:\/\//.test(videoUrl) || ADULT_BLOCK_RE.test(title)) continue;
      items.push({
        id: `custom_${i}_${videoUrl.slice(-12)}`,
        title,
        videoUrl,
        cover: typeof row?.cover === 'string' ? row.cover : typeof row?.pic === 'string' ? row.pic : undefined,
        typeName: typeof row?.category === 'string' ? row.category : '自定义短剧',
        sourceKey: 'custom_short',
        sourceName: '自定义短剧源',
      });
    }
  }

  // 2) 严格只拉短剧分类（常规短剧扫描非成人源；成人短剧仅扫描成人源的剧情/传媒/短剧分类）
  const targetSources = (body.sources || [])
    .filter((s) => s && s.url && (isAdultTab ? isAdultSourceConfig(s) : !isAdultSourceConfig(s)))
    .slice(0, 18);

  const settled = await Promise.allSettled(
    targetSources.map(async (src) => {
      const classes = await getSourceClasses(src.url);
      let matchedClasses: Array<{ type_id: string; type_name: string }>;
      if (isAdultAiTab) {
        // 专属 AI 成人短剧：严格抓取 AI短剧 / AI漫剧 分类（排除换脸类）
        matchedClasses = classes
          .filter((c) => ADULT_AI_DRAMA_CLASS_RE.test(c.type_name) && !/换脸/i.test(c.type_name))
          .slice(0, 3);
      } else if (isAdultTab) {
        // 成人短剧：优先排在前面的短剧 / AI短剧 / 剧情传媒分类
        const preferred = classes
          .filter((c) => ADULT_DRAMA_CLASS_RE.test(c.type_name) && !/换脸/i.test(c.type_name))
          .sort((a, b) => {
            const sa = /短剧/i.test(a.type_name) ? 0 : 1;
            const sb = /短剧/i.test(b.type_name) ? 0 : 1;
            return sa - sb;
          });
        matchedClasses = (preferred.length > 0 ? preferred : classes).slice(0, 4);
      } else {
        matchedClasses = classes.filter((c) => matchShortDramaCategory(c.type_name, category)).slice(0, 4);
        // 若某细分（如古装/都市）在该源只有统一的「短剧/爽文短剧」大类，则先拉大类再按标题细分
        if (matchedClasses.length === 0 && (category === 'ancient' || category === 'urban')) {
          matchedClasses = classes.filter((c) => LIVE_ACTION_DRAMA_RE.test(c.type_name)).slice(0, 2);
        }
      }

      const sep = src.url.includes('?') ? '&' : '?';
      const out: ShortFeedItem[] = [];
      for (const cls of matchedClasses) {
        const pageData = await fetchJsonSafe(
          `${src.url}${sep}ac=videolist&t=${encodeURIComponent(cls.type_id)}&pg=${page}`,
          isAdultAiTab ? 8000 : 6000
        );
        const list = Array.isArray(pageData?.list) ? (pageData.list as Array<Record<string, unknown>>) : [];
        for (const v of list.slice(0, isAdultAiTab ? 20 : 12)) {
          const title = String(v.vod_name || '').trim();
          const typeName = String(v.type_name || cls.type_name || '').trim();
          if (!title) continue;
          if (!isAdultTab && ADULT_BLOCK_RE.test(`${title} ${typeName}`)) continue;
          if (!isAdultTab && category === 'ancient' && !ANCIENT_DRAMA_RE.test(`${title} ${typeName}`)) continue;
          if (!isAdultTab && category === 'urban' && !URBAN_DRAMA_RE.test(`${title} ${typeName}`)) continue;
          const playableList = extractPlayableList(String(v.vod_play_url || ''));
          if (playableList.length === 0) continue;
          out.push({
            id: `${src.key}_${v.vod_id}_${page}`,
            title,
            videoUrl: playableList[0],
            cover: typeof v.vod_pic === 'string' ? v.vod_pic : undefined,
            typeName,
            remarks: typeof v.vod_remarks === 'string' ? v.vod_remarks : undefined,
            sourceKey: src.key,
            sourceName: src.name,
            sourceUrl: src.url,
            vodId: String(v.vod_id || ''),
            episodeCount: playableList.length,
            episodes: playableList.length > 1 ? playableList : undefined,
          });
        }
      }
      return out;
    })
  );

  // 交错合并并按剧名聚合多源（支持短剧弹窗内查看来源数、测速与换源）
  const buckets = settled.map((r) => (r.status === 'fulfilled' ? r.value : []));
  const maxLen = Math.max(0, ...buckets.map((b) => b.length));
  const byTitle = new Map<string, ShortFeedItem>();
  const toVariant = (it: ShortFeedItem): ShortSourceVariant => ({
    id: it.id,
    sourceKey: it.sourceKey,
    sourceName: it.sourceName,
    sourceUrl: it.sourceUrl,
    vodId: it.vodId,
    videoUrl: it.videoUrl,
    episodeCount: it.episodeCount,
    episodes: it.episodes,
    remarks: it.remarks,
  });

  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      const item = bucket[i];
      if (!item) continue;
      const key = item.title.toLowerCase();
      const existing = byTitle.get(key);
      if (!existing) {
        const entry: ShortFeedItem = {
          ...item,
          altSources: [toVariant(item)],
        };
        byTitle.set(key, entry);
        items.push(entry);
      } else {
        const alts = existing.altSources ?? (existing.altSources = [toVariant(existing)]);
        if (!alts.some((v) => v.sourceKey === item.sourceKey)) {
          alts.push(toVariant(item));
          if (!existing.cover && item.cover) existing.cover = item.cover;
        }
      }
    }
  }

  for (const entry of items) {
    if (entry.altSources && entry.altSources.length <= 1) {
      delete entry.altSources;
    }
  }

  const payload = {
    list: items.slice(0, 60),
    hasMore: items.length >= 12 && page < 20,
    page,
  };
  if (payload.list.length > 0) {
    const isDegraded = payload.list.length < 24 && targetSources.length >= 6;
    setCache(feedCacheKey, payload, isDegraded ? 45 * 1000 : 10 * 60 * 1000);
  }

  return NextResponse.json(payload);
}
