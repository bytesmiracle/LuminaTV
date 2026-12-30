/**
 * 免费可商用背景音乐（BGM）与短视频音效（SFX）解析库。
 * 数据源：Envato Mixkit（Mixkit Stock Music / Sound Effects Free License，免费可商用、无需署名）。
 */

export type MaterialKind = 'bgm' | 'sfx';

export interface MaterialCategory {
  id: string;
  label: string;
  kind: MaterialKind;
  path: string;
  desc: string;
}

export interface MaterialAudioItem {
  id: string;
  title: string;
  author: string;
  category: string;
  kind: MaterialKind;
  duration: string;
  audioUrl: string;
  license: string;
}

export const BGM_CATEGORIES: MaterialCategory[] = [
  { id: 'bgm-trending', label: '热门精选', kind: 'bgm', path: '/free-stock-music/', desc: '全网短视频高频使用的免版权背景配乐' },
  { id: 'bgm-cinematic', label: '电影史诗', kind: 'bgm', path: '/free-stock-music/mood/cinematic/', desc: '大气恢弘、大片质感与宣传片配乐' },
  { id: 'bgm-vlog', label: '轻快Vlog', kind: 'bgm', path: '/free-stock-music/mood/happy/', desc: '阳光明快、日常记录与旅行探店 BGM' },
  { id: 'bgm-chill', label: '治愈舒缓', kind: 'bgm', path: '/free-stock-music/mood/calm/', desc: '温暖钢琴、解压助眠与旁白解说背景乐' },
  { id: 'bgm-electronic', label: '动感电子', kind: 'bgm', path: '/free-stock-music/electronica/', desc: '科技开箱、节奏卡点与潮流混剪' },
  { id: 'bgm-hiphop', label: '节拍嘻哈', kind: 'bgm', path: '/free-stock-music/hip-hop/', desc: '鼓点律动、街拍穿搭与城市街头风' },
  { id: 'bgm-suspense', label: '紧张悬疑', kind: 'bgm', path: '/free-stock-music/mood/dramatic/', desc: '剧情反转、科普揭秘与故事解说配乐' },
  { id: 'bgm-funny', label: '欢快搞笑', kind: 'bgm', path: '/free-stock-music/mood/playful/', desc: '萌宠日常、搞笑段子与轻松综艺风' },
];

export const SFX_CATEGORIES: MaterialCategory[] = [
  { id: 'sfx-whoosh', label: '转场嗖声', kind: 'sfx', path: '/free-sound-effects/whoosh/', desc: '画面切换、文字飞入与炫酷转场必备' },
  { id: 'sfx-ui', label: '按键提示', kind: 'sfx', path: '/free-sound-effects/notification/', desc: '叮咚提示、弹窗出现、鼠标点击与点赞音效' },
  { id: 'sfx-applause', label: '鼓掌欢呼', kind: 'sfx', path: '/free-sound-effects/applause/', desc: '现场掌声、欢呼喝彩与节目收尾氛围' },
  { id: 'sfx-cartoon', label: '搞笑卡通', kind: 'sfx', path: '/free-sound-effects/cartoon/', desc: '综艺整活、弹跳滑稽与反转搞笑音效' },
  { id: 'sfx-nature', label: '自然环境', kind: 'sfx', path: '/free-sound-effects/nature/', desc: '雨声、风声、鸟鸣、海浪与白噪音环境音' },
  { id: 'sfx-cinematic', label: '电影震撼', kind: 'sfx', path: '/free-sound-effects/cinematic/', desc: '重低音冲击、片头震撼与紧张铺垫音效' },
  { id: 'sfx-laugh', label: '人声笑声', kind: 'sfx', path: '/free-sound-effects/laugh/', desc: '观众笑声、惊讶叹气与人群氛围人声' },
  { id: 'sfx-tech', label: '科技未来', kind: 'sfx', path: '/free-sound-effects/technology/', desc: '电流故障、机械扫描与科幻界面音效' },
];

/** 常见短视频中文关键词 -> 英文精准检索词映射 */
const ZH_TO_EN_MAP: Array<[RegExp, string]> = [
  [/转场|嗖|划过|飞入|切屏/, 'whoosh'],
  [/鼓掌|掌声|拍手|喝彩|欢呼/, 'applause'],
  [/笑声|大笑|哄笑|搞笑笑/, 'laugh'],
  [/搞笑|滑稽|卡通|综艺|整活/, 'cartoon'],
  [/叮咚|提示|消息|通知|弹窗|点赞/, 'notification'],
  [/点击|鼠标|按键|按钮/, 'click'],
  [/打字|键盘/, 'typing'],
  [/雨声|下雨|雷雨/, 'rain'],
  [/打雷|雷声/, 'thunder'],
  [/风声|刮风/, 'wind'],
  [/海浪|大海|波浪/, 'ocean'],
  [/鸟叫|鸟鸣|森林/, 'birds'],
  [/火焰|篝火|燃烧/, 'fire'],
  [/流水|溪流|水滴/, 'water'],
  [/心跳/, 'heartbeat'],
  [/脚步|走路/, 'footsteps'],
  [/爆炸|轰鸣/, 'explosion'],
  [/钟声|时钟|滴答|倒计时/, 'clock'],
  [/警报|警笛/, 'alarm'],
  [/刹车|汽车|引擎/, 'car'],
  [/开门|关门|敲门/, 'door'],
  [/玻璃|碎裂/, 'glass'],
  [/相机|快门|拍照/, 'camera'],
  [/硬币|金币|收钱/, 'coin'],
  [/故障|电流|闪烁/, 'glitch'],
  [/游戏|胜利|升级|通关/, 'game'],
  [/震撼|重低音|冲击|大片/, 'impact'],
  [/史诗|电影|宏大|交响/, 'cinematic'],
  [/钢琴|琴声/, 'piano'],
  [/吉他|民谣/, 'guitar'],
  [/悬疑|紧张|恐怖|惊悚/, 'suspense'],
  [/悲伤|伤感|催泪/, 'sad'],
  [/欢快|开心|轻快|阳光|活力/, 'happy'],
  [/治愈|舒缓|安静|放松|助眠|轻音乐/, 'calm'],
  [/浪漫|爱情|甜蜜/, 'romantic'],
  [/科技|科幻|未来|电子/, 'tech'],
  [/嘻哈|说唱|节奏|卡点/, 'hip hop'],
  [/爵士|咖啡/, 'jazz'],
  [/摇滚|燃/, 'rock'],
  [/古风|中国风|国风|笛子/, 'asian'],
  [/圣诞|节日/, 'christmas'],
  [/家庭|亲子|家人|宝宝|儿童/, 'family'],
  [/温馨|温暖|温情/, 'warm'],
  [/美食|做饭|料理|厨房/, 'cooking'],
  [/运动|健身|跑步|体育/, 'workout'],
  [/旅行|旅游|自驾|风景/, 'travel'],
  [/励志|正能量|奋斗|热血/, 'motivational'],
  [/宠物|萌宠|猫|狗/, 'pet'],
  [/商业|企业|宣传|商务|科技感/, 'corporate'],
  [/婚礼|结婚/, 'wedding'],
  [/校园|青春|毕业/, 'acoustic'],
  [/夏天|夏日|海边/, 'summer'],
  [/夜晚|深夜|晚安/, 'night'],
];

/** 本地高频词典优先，未命中时自动调用有道词典联想（国内直连 <100ms）转精准英文关键词 */
export async function resolveMaterialEnglishQuery(rawQuery: string): Promise<string> {
  const q = rawQuery.trim();
  if (!q) return '';
  if (/^[a-z0-9\s\-_]+$/i.test(q)) return q;
  for (const [pattern, en] of ZH_TO_EN_MAP) {
    if (pattern.test(q)) return en;
  }
  try {
    const res = await fetch(
      `https://dict.youdao.com/suggest?q=${encodeURIComponent(q)}&le=eng&num=1&doctype=json`,
      { signal: AbortSignal.timeout(3000) }
    );
    if (res.ok) {
      const json = (await res.json()) as {
        data?: { entries?: Array<{ explain?: string }> };
      };
      const explain = json?.data?.entries?.[0]?.explain || '';
      // 提取第一个纯英文单词/短语（去除词性如 n. / adj. 及分号后的近义词）
      const cleaned = explain
        .split(/[;；,，]/)[0]
        .replace(/^(?:n|v|vt|vi|adj|adv|prep|conj|int)\.\s*/i, '')
        .replace(/[^a-z\s-]/gi, ' ')
        .trim();
      const firstWord = cleaned.split(/\s+/).filter((w) => w.length >= 2)[0];
      if (firstWord) return firstWord.toLowerCase();
    }
  } catch { /* 忽略 */ }
  return q;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/** 从 Mixkit 列表页 HTML 中提取标题、作者/时长与完整可商用 MP3 链接 */
export function parseMixkitHtml(html: string, kind: MaterialKind, categoryLabel: string): MaterialAudioItem[] {
  const cards = html.split('<div class="item-grid__item">').slice(1);
  const items: MaterialAudioItem[] = [];
  const seen = new Set<string>();

  for (const card of cards) {
    const urlMatch = card.match(/data-audio-player-preview-url-value="(https:\/\/assets\.mixkit\.co\/[^"]+\.(?:mp3|wav))"/i);
    if (!urlMatch?.[1]) continue;
    const audioUrl = urlMatch[1].trim();
    if (seen.has(audioUrl)) continue;
    seen.add(audioUrl);

    const titleMatch = card.match(/class="item-grid-card__title"[^>]*>([^<]+)</i);
    const authorMatch = card.match(/class="item-grid-music-preview__author"[^>]*>([^<]+)</i);
    const durMatch = card.match(/class="audio-player__time"[^>]*>([^<]+)</i);
    const idMatch = audioUrl.match(/\/(\d+)(?:-preview)?\.(?:mp3|wav)$/i);

    const title = decodeHtmlEntities(titleMatch?.[1] || (kind === 'bgm' ? '免费商用配乐' : '免费商用音效'));
    const rawAuthor = decodeHtmlEntities(authorMatch?.[1] || '').replace(/^by\s+/i, '').trim();
    const duration = decodeHtmlEntities(durMatch?.[1] || '').trim();

    items.push({
      id: `mixkit_${kind}_${idMatch?.[1] || items.length}`,
      title,
      author: rawAuthor || 'Mixkit 免版权库',
      category: categoryLabel,
      kind,
      duration,
      audioUrl,
      license: '免费商用 · 免署名',
    });
    if (items.length >= 36) break;
  }

  return items;
}
