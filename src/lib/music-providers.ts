export type MusicPlatform = 'netease' | 'tencent' | 'kuwo' | 'kugou' | 'bilibili' | 'audius' | 'radio' | 'podcast';

export interface MusicTrack {
  id: string;
  name: string;
  artist: string;
  album: string;
  source: MusicPlatform;
  picId?: string;
  lyricId?: string;
  coverUrl?: string;
  /** Meting / 直链可播音频地址 */
  playUrl?: string;
  /** Meting LRC 歌词地址 */
  lrcUrl?: string;
  /** 广播电台或直链音频 */
  directUrl?: string;
  isRadio?: boolean;
  /** 网易云/QQ 等标为 VIP 试听，在开启洛雪脚本时保留以供解析 */
  isVip?: boolean;
}

export interface LxSourceScript {
  id: string;
  name: string;
  version?: string;
  author?: string;
  description?: string;
  homepage?: string;
  sourceUrl?: string;
  code: string;
  supportedSources?: string[];
  updatedAt: number;
}

export interface LrcLine {
  time: number;
  text: string;
}

export const MUSIC_PLATFORM_LABELS: Record<MusicPlatform, string> = {
  netease: '网易云',
  tencent: 'QQ音乐',
  kuwo: '酷我',
  kugou: '酷狗',
  bilibili: 'B站音乐',
  audius: 'Audius',
  radio: '电台',
  podcast: '播客',
};

export const LX_SOURCE_LABELS: Record<string, string> = {
  wy: '网易云',
  tx: 'QQ音乐',
  kg: '酷狗',
  kw: '酷我',
  mg: '咪咕',
};

export const DEFAULT_MUSIC_API = 'https://music-api.gdstudio.xyz/api.php';

/** 内置 24/7 国内高速直连在线音乐电台（实测 200 OK audio/mpeg，无需代理秒开） */
export const CURATED_RADIO_STATIONS: MusicTrack[] = [
  {
    id: 'radio_cn_pop',
    name: '流行热歌电台 · 24小时不停播',
    artist: '蜻蜓音乐电台',
    album: '华语流行 · 实时热播',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/20211686/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cn_classic',
    name: '经典老歌怀旧台',
    artist: '蜻蜓音乐电台',
    album: '80/90/00 年代金曲',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/5022308/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cn_cantonese',
    name: '粤语金曲精选台',
    artist: '蜻蜓音乐电台',
    album: '港乐经典 · 24/7',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/4915/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cn_chill',
    name: '轻音乐与工作专注台',
    artist: '蜻蜓音乐电台',
    album: '纯音乐 / 舒缓减压',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/4969/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cn_hit',
    name: '华语音乐新歌台',
    artist: '蜻蜓音乐电台',
    album: '全天华语好歌',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/15318703/64k.mp3',
    isRadio: true,
  },
];

/** 解析标准 LRC 歌词文本为按时间排序的歌词行 */
export function parseLrc(raw: string): LrcLine[] {
  if (!raw || typeof raw !== 'string') return [];
  const lines: LrcLine[] = [];
  const timeRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  for (const row of raw.split(/\r?\n/)) {
    const times: number[] = [];
    let m: RegExpExecArray | null;
    timeRe.lastIndex = 0;
    while ((m = timeRe.exec(row)) !== null) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const ms = m[3] ? parseInt(m[3].padEnd(3, '0'), 10) : 0;
      times.push(min * 60 + sec + ms / 1000);
    }
    const text = row.replace(timeRe, '').trim();
    if (!text) continue;
    for (const t of times) {
      lines.push({ time: t, text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

export function sanitizeMusicFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100) || 'music';
}

/** 网易云 30s VIP 试听目录、QQ 音乐 RS02 试听片段与 Apple 30s 试听域名 */
export function isKnownTrialAudioUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  return /\/jd-musicrep-ts\/|\/RS02[0-9A-Za-z]+\.|itunes\.apple\.com|mzstatic\.com/i.test(url);
}

/** 清理 B 站搜索标题里的 <em class="keyword"> 高亮标签与常见 HTML 实体 */
export function cleanBilibiliTitle(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 解析洛雪自定义音源脚本注释头 (@name / @version / @author / @description / @homepage) */
export function parseLxScriptMeta(code: string): {
  name: string;
  version?: string;
  author?: string;
  description?: string;
  homepage?: string;
} {
  const head = (code || '').slice(0, 4096);
  const pick = (tag: string): string | undefined => {
    const m = head.match(new RegExp(`^\\s*(?:\\/\\/|\\*)?\\s*@${tag}\\s+(.+)$`, 'im'));
    return m?.[1]?.trim() || undefined;
  };
  return {
    name: pick('name') || '未命名洛雪音源',
    version: pick('version'),
    author: pick('author'),
    description: pick('description'),
    homepage: pick('homepage'),
  };
}

export function mapPlatformToLxSource(platform: MusicPlatform): string | null {
  switch (platform) {
    case 'netease':
      return 'wy';
    case 'tencent':
      return 'tx';
    case 'kugou':
      return 'kg';
    case 'kuwo':
      return 'kw';
    default:
      return null;
  }
}
