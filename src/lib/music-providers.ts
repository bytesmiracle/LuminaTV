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

/** 内置精选在线电台（全部经真实音频流测活验证，覆盖华语流行/粤语/经典/古典/轻音乐/新闻/相声评书） */
export const CURATED_RADIO_STATIONS: MusicTrack[] = [
  {
    id: 'radio_891_hd',
    name: '891 线上音乐台 · 192K 高清',
    artist: '华语流行',
    album: '高清 AAC · 全天流行金曲',
    source: 'radio',
    directUrl: 'https://live.fm891.net/192k.aac',
    isRadio: true,
  },
  {
    id: 'radio_asiafm_hd',
    name: 'AsiaFM 亚洲音乐台',
    artist: '亚洲热播',
    album: '华语 / 欧美 / 日韩流行金曲',
    source: 'radio',
    directUrl: 'http://asiafm.hk:8000/asiahd',
    isRadio: true,
  },
  {
    id: 'radio_asiafm_yue',
    name: 'AsiaFM 亚洲粤语台',
    artist: '粤语金曲',
    album: '港乐经典 · 粤语流行精选',
    source: 'radio',
    directUrl: 'http://yyt.asiafm.net:8000/asiafm',
    isRadio: true,
  },
  {
    id: 'radio_gd_music',
    name: '广东音乐之声 FM99.3',
    artist: '城市音乐台',
    album: '华南人气音乐广播 · 流行与粤语',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/1260/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_sh_947',
    name: '上海经典 947 · FM94.7',
    artist: '古典与经典',
    album: '经典音乐广播 · 优雅精选',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/267/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cd_946',
    name: '成都经典 946',
    artist: '城市音乐台',
    album: '怀旧金曲与经典流行',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/4886/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_liangguang',
    name: '两广之声音乐台',
    artist: '粤语流行',
    album: '粤语老歌与流行金曲',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/20500149/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_huaiji',
    name: '怀集音乐之声',
    artist: '流行音乐',
    album: '华语热歌与经典金曲',
    source: 'radio',
    directUrl: 'https://lhttp.qingting.fm/live/4804/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_morning',
    name: '清晨音乐台',
    artist: '舒缓轻快',
    album: '早安唤醒 · 轻快华语好歌',
    source: 'radio',
    directUrl: 'https://lhttp.qingting.fm/live/4915/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cn_hit',
    name: '华语音乐新歌台',
    artist: '华语流行',
    album: '全天华语新歌与热门单曲',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/15318703/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cn_chill',
    name: '轻音乐与工作专注台',
    artist: '轻音乐',
    album: '纯音乐 / 学习办公 / 舒缓减压',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/4969/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_tw_classical',
    name: '古典音乐台 FM97.7 · 192K',
    artist: '古典乐',
    album: '高清交响与钢琴古典乐',
    source: 'radio',
    directUrl: 'http://59.120.88.155:8000/live.mp3',
    isRadio: true,
  },
  {
    id: 'radio_classical_50',
    name: '50 首经典古典音乐',
    artist: '古典乐',
    album: '世界名曲精选循环',
    source: 'radio',
    directUrl: 'https://lhttp-hw.qtfm.cn/live/5022308/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_night_hk',
    name: '夜空传情音乐台 · 160K',
    artist: '深夜情歌',
    album: '深夜陪伴 · 经典华语与粤语情歌',
    source: 'radio',
    directUrl: 'http://procyon.shoutca.st:8492/listen.mp3',
    isRadio: true,
  },
  {
    id: 'radio_hardbest',
    name: 'HardBestFM 电子节拍 · 192K',
    artist: '电子舞曲',
    album: '高能电子节拍 · 运动提神',
    source: 'radio',
    directUrl: 'https://fm.hardbest.cn/listen/hardcore/radio.mp3',
    isRadio: true,
  },
  {
    id: 'radio_cnr1',
    name: 'CNR-1 中国之声',
    artist: '新闻资讯',
    album: '中央人民广播电台综合新闻',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/15318317/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_ah_story',
    name: '安徽小说评书广播',
    artist: '有声评书',
    album: '经典评书与长篇小说连播',
    source: 'radio',
    directUrl: 'https://lhttp.qtfm.cn/live/1951/64k.mp3',
    isRadio: true,
  },
  {
    id: 'radio_deyunshe',
    name: '德云社相声合集台',
    artist: '曲艺相声',
    album: '经典相声段子全天连播',
    source: 'radio',
    directUrl: 'https://proxy.breezeradio.com.cn/proxy/audio?url=https%3A%2F%2Fstream.zeno.fm%2Fyqawwmweq8mtv',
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
