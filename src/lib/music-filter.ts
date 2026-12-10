import { getCache, setCache } from './fetch-utils';
import { isKnownTrialAudioUrl, type MusicTrack } from './music-providers';

export { isKnownTrialAudioUrl };

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FEE_CACHE_TTL = 2 * 60 * 60 * 1000;

export interface NeteaseSongFeeInfo {
  fee: number;
  durationMs: number;
}

/** Netease fee 口径：1 = VIP 仅试听 30s，4 = 付费数字专辑仅试听 30s；0 / 8 为全曲可播 */
export function isTrialFee(fee: number | undefined | null): boolean {
  return fee === 1 || fee === 4;
}

/**
 * 批量查询网易云歌曲的版权收费标记（单次最多 100 首，结果缓存 2 小时）：
 * 用于从热歌榜 / 搜索 / 歌手热门里剔除「只有 30 秒试听」的曲目。
 */
export async function fetchNeteaseSongFees(ids: string[]): Promise<Map<string, NeteaseSongFeeInfo>> {
  const out = new Map<string, NeteaseSongFeeInfo>();
  const missing: string[] = [];

  for (const raw of ids) {
    const id = raw.trim();
    if (!/^\d+$/.test(id) || out.has(id)) continue;
    const cached = getCache<NeteaseSongFeeInfo>(`netease-fee:${id}`);
    if (cached) {
      out.set(id, cached);
    } else if (!missing.includes(id)) {
      missing.push(id);
    }
  }

  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    try {
      const res = await fetch(`https://music.163.com/api/song/detail/?ids=[${chunk.join(',')}]`, {
        headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Accept: 'application/json' },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        songs?: Array<{ id?: number | string; fee?: number; duration?: number }>;
      };
      for (const s of json.songs ?? []) {
        if (s?.id == null) continue;
        const sid = String(s.id);
        const info: NeteaseSongFeeInfo = {
          fee: typeof s.fee === 'number' ? s.fee : 0,
          durationMs: typeof s.duration === 'number' ? s.duration : 0,
        };
        setCache(`netease-fee:${sid}`, info, FEE_CACHE_TTL);
        out.set(sid, info);
      }
    } catch {
      // 上游波动时静默跳过本批，不拖垮整体响应
    }
  }

  return out;
}

/** 从列表中剔除 30 秒试听链接与网易云 VIP/付费试听曲目（开启洛雪音源时保留并标为 isVip 供解锁） */
export async function filterOutTrialTracks(
  tracks: MusicTrack[],
  opts?: { keepVipForLx?: boolean }
): Promise<MusicTrack[]> {
  const keepVip = Boolean(opts?.keepVipForLx);
  const nonPreview = keepVip ? [...tracks] : tracks.filter((t) => !isKnownTrialAudioUrl(t.playUrl));
  const neteaseIds = nonPreview
    .filter((t) => t.source === 'netease' && /^\d+$/.test(t.id))
    .map((t) => t.id);

  if (neteaseIds.length === 0) return nonPreview;

  const feeMap = await fetchNeteaseSongFees(neteaseIds);
  if (feeMap.size === 0) return nonPreview;

  if (keepVip) {
    return nonPreview.map((t) => {
      if (t.source !== 'netease' || !/^\d+$/.test(t.id)) return t;
      const info = feeMap.get(t.id);
      return info && isTrialFee(info.fee) ? { ...t, isVip: true } : t;
    });
  }

  return nonPreview.filter((t) => {
    if (t.source !== 'netease' || !/^\d+$/.test(t.id)) return true;
    const info = feeMap.get(t.id);
    return !info || !isTrialFee(info.fee);
  });
}
