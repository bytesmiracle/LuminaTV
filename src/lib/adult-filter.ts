const ADULT_SOURCE_NAME_RE =
  /^成人|成人|色情|伦理|倫理|福利|麻豆|探花|黑料|杏吧|色播|番号|黄仓|老色逼|大奶|奶香|玉兔|森林|辣椒|鲨鱼|乐播|草榴|老鸭|抖阴|糖心|奥斯卡|91md|hsck|lsbzy|jkun|yutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|semao|aosikazy|porn|xxx/i;

const ADULT_SOURCE_HOST_RE =
  /(?:hsckzy|lsbzy|jkunzy|apiyutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|91md|semao|madou|tangxin|laoya|caoliu|senlin|aosikazy|porn|xxx)/i;

/** 识别是否为成人源：isAdult 标记、名称或已知成人站域名特征（纯函数，前后端共用） */
export function isAdultSourceConfig(src: { isAdult?: boolean; name?: string; url?: string }): boolean {
  if (src.isAdult) return true;
  const name = (src.name || '').trim();
  if (name && ADULT_SOURCE_NAME_RE.test(name)) return true;
  const url = (src.url || '').trim();
  if (url && ADULT_SOURCE_HOST_RE.test(url)) return true;
  return false;
}
