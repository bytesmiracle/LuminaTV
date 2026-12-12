/**
 * 成人源与成人内容统一识别规则（前后端共用，避免搜索/最新入库/片库漏网）：
 * 1) 源名称或域名匹配已知成人站点特征
 * 2) 分类标签 (typeName) 匹配中文/日韩/欧美成人及 DMM/AV/FC2 特征
 * 3) 标题 (name) 匹配明确成人色情词、日文 AV 敏感词或主流番号前缀
 */

const ADULT_SOURCE_NAME_RE =
  /^成人|成人|色情|伦理|倫理|福利|麻豆|探花|黑料|杏吧|色播|番号|黄仓|老色逼|大奶|奶香|玉兔|森林|辣椒|鲨鱼|乐播|草榴|老鸭|抖阴|糖心|奥斯卡|91md|11ba|hsck|lsbzy|jkun|yutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|semao|aosikazy|porn|xxx/i;

const ADULT_SOURCE_HOST_RE =
  /(?:hsckzy|lsbzy|jkunzy|apiyutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|91md|(?:^|[./-])11ba(?:[./-]|$)|semao|madou|tangxin|laoya|caoliu|senlin|aosikazy|porn|xxx)/i;

export const ADULT_TYPE_RE =
  /伦理|倫理|福利|色情|情色|成人|里番|肉番|写真|寫真|三级|三級|午夜|禁片|18\+|限制级|无码|無碼|有码|有碼|av解说|\bav\b|\bjav\b|\bfc2\b|独家dmm|\bdmm\b|onlyfans|fansone|pornhub|xvideos|swag|麻豆|糖心|蜜桃|天美|果冻|星空传媒|精东|精東|大象传媒|兔子先生|皇家华人|香蕉视频|草莓视频|杏吧|mini传媒|91视频|91传媒|抖阴|探花|网曝|網曝|黑料|吃瓜|门事件|网红泄密|福利姬|网黄|激情口交|口交|口爆|颜射|颜吹|内射|內射|中出|潮吹|乳交|足交|肛交|群p|3p|多p|\bsm\b|调教|調教|强奸|強姦|迷奸|乱伦|亂倫|轮奸|人妻|熟女|少妇|少婦|嫩模|巨乳|美乳|爆乳|贫乳|白虎|丝袜|絲襪|黑丝|白丝|制服诱惑|cosplay|黑丝诱惑|绝美少女|少女福利|萝莉|蘿莉|偷拍|自拍|主播视讯|主播秀色|国产主播|韩国主播|国产专区|国产自拍|国产传媒|欧美无码|亚洲有码|亚洲无码|日本伦理|韩国伦理|日本福利|理论片|同性片|性爱|做爱|性交|高潮|春药|媚药|媚薬|痴女|女优|女優|男优|h动漫|h漫|本子|ai换脸|重口|猎奇|情趣|诱惑|极品|推特|porn|xxx/i;

export const ADULT_TITLE_RE =
  /母狗|大鸡巴|探花|操小|爆操|白虎穴|嫩小穴|肉棒|舔食|潮吹|潮吹き|内射|中出し|颜射|顔射|口爆|口交|激情口交|口内射精|乱伦|無碼|无码|有碼|有码|無修正|中出|群p|丝袜诱惑|福利姬|91沈先生|麻豆传媒|糖心vlog|网曝门|黑料吃瓜|后入|嫩逼|骚逼|强奸|迷奸|约炮|换妻|绿帽|自拍流出|泄密|裸聊|脱衣舞|啪啪|独家dmm|绝美少女|神乳|巨乳娘|爆乳|美乳|敏感乳首|乳首|媚薬|媚药|痴女|パイズリ|フェラ|オナニー|ハメ撮り|手コキ|立ちバック|風俗|ソープ|デリヘル|AV女優|寝取られ|ぶっかけ|マンコ|オマンコ|チンポ|セックス|fc2[-\s]?ppv|\b(?:ssis|ssni|ipx|ipzz|midv|mide|abp|abw|stars|sone|jur|juq|jul|cawd|mimk|pppe|pred|sdnm|snis|heyzo|1pondo|tokyo-hot)[-\s]?\d{3,5}\b/i;

/** 识别是否为成人源：isAdult 标记、名称或已知成人站域名特征（纯函数，前后端共用） */
export function isAdultSourceConfig(src: { isAdult?: boolean; name?: string; url?: string }): boolean {
  if (src.isAdult) return true;
  const name = (src.name || '').trim();
  if (name && ADULT_SOURCE_NAME_RE.test(name)) return true;
  const url = (src.url || '').trim();
  if (url && ADULT_SOURCE_HOST_RE.test(url)) return true;
  return false;
}

/** 识别分类名是否属于成人/敏感类别 */
export function isAdultTypeName(typeName: string | undefined): boolean {
  if (!typeName) return false;
  return ADULT_TYPE_RE.test(typeName);
}

/** 识别片名是否命中成人/敏感词或主流 AV 番号 */
export function isAdultTitle(title: string | undefined): boolean {
  if (!title) return false;
  return ADULT_TITLE_RE.test(title);
}

/** 综合判定单条视频结果是否属于成人内容（覆盖源标记、分类名、片名三层） */
export function isAdultContentItem(item: {
  isAdult?: boolean;
  sourceName?: string;
  sourceUrl?: string;
  typeName?: string;
  name?: string;
  title?: string;
}): boolean {
  if (isAdultSourceConfig({ isAdult: item.isAdult, name: item.sourceName, url: item.sourceUrl })) {
    return true;
  }
  if (isAdultTypeName(item.typeName)) return true;
  if (isAdultTitle(item.name || item.title)) return true;
  return false;
}
