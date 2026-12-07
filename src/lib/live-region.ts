import type { LiveChannelItem } from '@/components/live-channel-list';

export type LiveRegion = 'domestic' | 'hmt' | 'international';

export interface ClassifiedChannel {
  channel: LiveChannelItem;
  region: LiveRegion;
  subCategory: string;
  isSports: boolean;
}

const HMT_NAME_OR_GROUP_RE =
  /香港|台灣|台湾|澳門|澳门|港澳台|港台|凤凰|鳳凰|翡翠|明珠|無線|无线|TVB|RTHK|ViuTV|HOY|Now\s*新闻|Now\s*TV|中视|中視|华视|華視|台视|台視|民视|民視|公视|公視|三立|东森|東森|TVBS|中天|年代|壹电视|壹電視|纬来|緯來|靖天|八大|龙祥|龍祥|澳视|澳視|莲花|蓮花|Hong\s*Kong|Taiwan|Macau/i;

const HMT_ID_RE = /\.(hk|tw|mo)(@|$)/i;

const DOMESTIC_RE =
  /CCTV|央视|央視|卫视|衛視|地方台|国内|國內|中国|中國|北京|上海|广东|廣東|浙江|江苏|江蘇|湖南|湖北|四川|山东|山東|河南|河北|安徽|福建|江西|辽宁|遼寧|吉林|黑龙江|黑龍江|山西|陕西|陝西|甘肃|甘肅|青海|云南|雲南|贵州|貴州|广西|廣西|海南|宁夏|寧夏|新疆|西藏|内蒙古|重庆|重慶|天津|深圳|广州|廣州|杭州|南京|武汉|武漢|成都|西安|青岛|青島|大连|大連|厦门|廈門|苏州|蘇州|宁波|寧波|金鹰|炫动|卡酷|嘉佳|优漫|哈哈|CHC|CGTN|CETV|教育台|数字付费|咪咕|百视通|华数|天映|足球|篮球|国内体育|其他项目/i;

const DOMESTIC_ID_RE = /\.cn(@|$)/i;
const CJK_RE = /[\u4e00-\u9fff]/;

const SPORTS_RE =
  /体育|體育|足球|篮球|籃球|乒乓|羽毛|网球|網球|排球|赛车|賽車|高尔夫|拳击|斯诺克|电竞|電競|CCTV-?5|五星体育|劲爆体育|广东体育|咪咕体育|Sports|Sport|ESPN|beIN|DAZN|Sky\s*Sports|Eurosport|NBA|NFL|MLB|UFC|WWE|F1|Golf|Tennis|Football|Soccer|Cricket/i;

/**
 * 判断频道归属大区：国内 / 港澳台 / 海外国际
 */
export function classifyLiveRegion(ch: LiveChannelItem): LiveRegion {
  const text = `${ch.name || ''} ${ch.group || ''}`;
  const tvg = `${ch.tvgId || ''} ${ch.sourceUrl || ''}`;

  // 港澳台优先判断（避免被通用中文规则吞入国内）
  if (HMT_NAME_OR_GROUP_RE.test(text) || HMT_ID_RE.test(tvg)) {
    return 'hmt';
  }

  // 明确标记为「国际体育」的归入海外国际（同时会在体育专区出现）
  if (/国际体育|國際體育/i.test(ch.group || '')) {
    return 'international';
  }

  // 国内频道：明确命中国内关键词、.cn 标识，或分组/频道含中文且非海外源
  if (DOMESTIC_RE.test(text) || DOMESTIC_ID_RE.test(tvg)) {
    return 'domestic';
  }

  // 纯中文频道名/中文分组默认归入国内（排除明确海外国家词）
  if (
    CJK_RE.test(text) &&
    !/日本|韩国|韓國|美国|美國|英国|英國|法国|法國|德国|德國|俄罗斯|俄羅斯|印度|新加坡|马来|泰國|泰国|越南|印尼|海外|国际|國際/.test(
      text
    )
  ) {
    return 'domestic';
  }

  return 'international';
}

/**
 * 将杂乱的原始分组（例如 iptv-org 的 "Culture;Documentary;Entertainment;General;Movies"）
 * 归一化为干净易读的中文二级分类。
 */
export function normalizeSubCategory(ch: LiveChannelItem, region: LiveRegion): string {
  const name = ch.name || '';
  const group = ch.group || '';
  const text = `${name} ${group}`;

  if (region === 'domestic') {
    if (/CCTV|央视|央視|CGTN/i.test(text)) return '央视 CCTV';
    if (/卫视|衛視/.test(text)) return '省级卫视';
    if (SPORTS_RE.test(text)) return '国内体育';
    if (/地方台|北京|上海|广东|浙江|江苏|湖南|湖北|四川|山东|河南|河北|安徽|福建|江西|辽宁|吉林|黑龙江|山西|陕西|甘肃|云南|贵州|广西|海南|重庆|天津|深圳|广州|杭州|南京|武汉|成都|西安/.test(text)) {
      return '地方台';
    }
    if (/电影|電影|影院|剧场|劇場|CHC|纪录|紀錄|纪实|紀實|科教|探索|少儿|少兒|动画|動畫|卡通/.test(text)) {
      return '影视与纪录';
    }
    return '综合频道';
  }

  if (region === 'hmt') {
    if (/香港|TVB|翡翠|明珠|RTHK|Viu|HOY|凤凰|鳳凰|Now|Hong\s*Kong|\.hk/i.test(`${text} ${ch.tvgId || ''}`)) {
      return '香港频道';
    }
    if (/台湾|台灣|中视|华视|台视|民视|公视|三立|东森|TVBS|中天|年代|纬来|八大|Taiwan|\.tw/i.test(`${text} ${ch.tvgId || ''}`)) {
      return '台湾频道';
    }
    return '澳门与综合';
  }

  // 海外国际：统一收束 iptv-org 多标签组合为 8 个干净中文类目
  if (SPORTS_RE.test(text)) return '国际体育';
  if (/News|Weather|Legislative|Public|新闻|新聞|资讯|資訊|CNN|BBC|NHK|ABC|NBC|CBS|Fox\s*News|Al\s*Jazeera|DW|France\s*24|Euronews|Bloomberg|CNBC/i.test(text)) {
    return '国际新闻';
  }
  if (/Movies|Series|Classic|Comedy|Cinema|Film|Drama|Action|Horror|Sci-?Fi|电影|剧集/i.test(text)) {
    return '电影与剧集';
  }
  if (/Documentary|Culture|Science|History|Education|Nature|Travel|Outdoor|Lifestyle|Cooking|Food|纪录|文化/i.test(text)) {
    return '纪实与文化';
  }
  if (/Animation|Kids|Family|Cartoon|Anime|动漫|少儿/i.test(text)) {
    return '动漫与少儿';
  }
  if (/Music|Entertainment|Show|Relax|音乐|娱乐/i.test(text)) {
    return '音乐与娱乐';
  }
  if (/Business|Finance|Tech|Auto|Shop|财经|科技/i.test(text)) {
    return '财经与科技';
  }
  return '综合频道';
}

export function classifyChannel(ch: LiveChannelItem): ClassifiedChannel {
  const region = classifyLiveRegion(ch);
  const subCategory = normalizeSubCategory(ch, region);
  const isSports =
    subCategory === '国内体育' ||
    subCategory === '国际体育' ||
    SPORTS_RE.test(`${ch.name || ''} ${ch.group || ''}`);
  return { channel: ch, region, subCategory, isSports };
}

const TV_LOGO_CDN = 'https://cdn.jsdelivr.net/gh/fanmingming/live@main/tv';

/**
 * 为缺失 tvg-logo 的电视频道推导公开台标地址（来源：GitHub 开源项目 fanmingming/live，走 jsDelivr CDN）：
 * - 优先保留 M3U 自带 logo
 * - 国内/港澳台频道按标准台名归一化（如 "CCTV-13" → "CCTV13"、"东方卫视4K" → "东方卫视"）
 * - 加载失败时由组件自动回退到双字徽标，不会出现破图
 */
export function resolveChannelLogoUrl(ch: LiveChannelItem, region?: LiveRegion): string | null {
  if (ch.logo && /^https?:\/\//i.test(ch.logo)) return ch.logo;

  const r = region ?? classifyLiveRegion(ch);
  // fanmingming/live 覆盖国内央视/卫视/主要地方台及港澳台频道
  if (r === 'international') return null;

  let name = (ch.name || '').trim();
  if (!name) return null;

  // 去掉括号备注与清晰度后缀（4K/HD/高清/超清/备用等）
  name = name
    .replace(/[\[(（【][^\]）)】]*[\])）】]/g, '')
    .replace(/\s*(4K|8K|UHD|FHD|HD|SD|1080P|720P|高清|超清|蓝光|标清|备用|测试|直播)\s*$/gi, '')
    .trim();

  // CCTV 系列标准化：CCTV-13 新闻 / CCTV-5+ 体育赛事 → CCTV13 / CCTV5+
  const cctvMatch = name.match(/^CCTV[\s\-_]*(\d+\+?)/i);
  if (cctvMatch) {
    return `${TV_LOGO_CDN}/${encodeURIComponent(`CCTV${cctvMatch[1]}`)}.png`;
  }

  // CGTN 系列标准化
  const cgtnMatch = name.match(/^CGTN[\s\-_]*([A-Za-z]+)/i);
  if (cgtnMatch) {
    return `${TV_LOGO_CDN}/${encodeURIComponent(`CGTN${cgtnMatch[1]}`)}.png`;
  }

  // 常见别名修正
  if (/^福建海峡卫视$/i.test(name)) name = '海峡卫视';
  if (/^凤凰卫视中文台?$/i.test(name)) name = '凤凰中文';
  if (/^凤凰卫视资讯台?$/i.test(name)) name = '凤凰资讯';
  if (/^凤凰卫视香港台?$/i.test(name)) name = '凤凰香港';

  name = name.replace(/\s+/g, '');
  if (!name) return null;
  return `${TV_LOGO_CDN}/${encodeURIComponent(name)}.png`;
}

export const REGION_SUBCATEGORY_ORDER: Record<LiveRegion, string[]> = {
  domestic: ['央视 CCTV', '省级卫视', '国内体育', '地方台', '影视与纪录', '综合频道'],
  hmt: ['香港频道', '台湾频道', '澳门与综合'],
  international: [
    '国际新闻',
    '国际体育',
    '电影与剧集',
    '纪实与文化',
    '动漫与少儿',
    '音乐与娱乐',
    '财经与科技',
    '综合频道',
  ],
};
