#!/usr/bin/env node
/**
 * 光影 · LuminaTV 源自动搜索、多轮验证与 7 天淘汰引擎（纯 Node 20+ 零依赖）
 *
 * 设计目标：
/**
 * 1) 全自动搜索 GitHub 近期活跃 / 高星仓库中的点播源（MacCMS v10）与直播源（M3U）
 * 2) 多轮严格验证：点播源（列表结构 + 片量 + m3u8 播放链 + 抽检可达性与延迟）；直播源（M3U 频道数 + 抽样测活）
 * 3) 老源可用保留、连续 7 天探测失败自动淘汰（账本持久化于 sources/ledger.json），偶发抖动不误杀，新源自动追加
 * 4) 同域去重：自动合并同站冗余参数/线路后缀（如 /from/xxx、/at/json、?ac=list、http/https），优先保留最优路线
 * 5) 可选大模型辅助（配置 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL 后自动润色新源中文名与分类；不配 100% 纯程序运行）
 * 6) 输出加密的 LibreTV-SourceList v2 订阅包 sources/lumina-sources.json，所有客户端一键订阅自动同步
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENCRYPTED_SOURCE_FORMAT = 'LuminaTV-Encrypted-SourceList';
const ENCRYPTED_SOURCE_VERSION = 1;

function deriveSourceKey() {
  const override = (process.env.LUMINA_SOURCE_KEY || '').trim();
  const seed =
    override || ['LuminaTV', 'bytesmiracle', 'SourceVault', '2026', 'v1-gcm-shield'].join('::');
  return crypto.createHash('sha256').update(seed, 'utf8').digest();
}

function isEncryptedEnvelope(raw) {
  return Boolean(
    raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      raw.format === ENCRYPTED_SOURCE_FORMAT &&
      raw.alg === 'aes-256-gcm' &&
      typeof raw.iv === 'string' &&
      typeof raw.tag === 'string' &&
      typeof raw.data === 'string'
  );
}

function encryptEnvelope(payload, updatedAt) {
  const key = deriveSourceKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(ENCRYPTED_SOURCE_FORMAT, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
  return {
    format: ENCRYPTED_SOURCE_FORMAT,
    version: ENCRYPTED_SOURCE_VERSION,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    data: encrypted.toString('base64url'),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function decryptEnvelope(envelope) {
  const key = deriveSourceKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64url'));
  decipher.setAAD(Buffer.from(ENCRYPTED_SOURCE_FORMAT, 'utf8'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, 'base64url')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8'));
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCES_DIR = path.join(ROOT_DIR, 'sources');
const LEDGER_PATH = path.join(SOURCES_DIR, 'ledger.json');
const OUTPUT_JSON_PATH = path.join(SOURCES_DIR, 'lumina-sources.json');
const REPORT_MD_PATH = path.join(SOURCES_DIR, 'REPORT.md');

const RETIRE_AFTER_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ADULT_RE =
  /成人|色情|伦理|倫理|福利|写真|寫真|av解说|\bav\b|\bjav\b|\bfc2\b|独家dmm|\bdmm\b|porn|xxx|18\+|麻豆|精东|精東|萝莉|蘿莉|人妻|熟女|少妇|无码|無碼|有码|有碼|色播|探花|网曝|主播视讯|主播秀色|国产主播|国产专区|国产自拍|国产传媒|反差|母狗|精品网红|教师学生|偷拍|乱伦|丝袜|制服|调教|中出|内射|颜射|口爆|口交|激情口交|绝美少女|群p|3p|\bsm\b|抖阴|糖心|蜜桃|天美|果冻|91|黑料|吃瓜|强奸|迷奸|换妻|约炮|绿帽|巨乳|美乳|爆乳|乳首|媚薬|媚药|白虎|潮吹|女优|女優|里番|肉番|h动漫|ai换脸|门事件|杏吧|福利姬/i;

const ADULT_HOST_RE =
  /(?:hsckzy|lsbzy|jkunzy|apiyutu|ddapi|douapi|155api|slapibf|danaizi|jipinvip|xingba|fhapi|heiliao|naixx|apilj|shayuapi|jingpinx|fqzy|ckzy|thzy|lbapi|91md|(?:^|[./-])11ba(?:[./-]|$)|semao|madou|tangxin|laoya|caoliu|senlin|aosikazy|porn|xxx)/i;

const VOD_URL_RE = /https?:\/\/[a-zA-Z0-9.-]+\/(?:api\.php\/provide\/vod|inc\/apijson\.php)(?:\/at\/json)?\/?/g;
const LIVE_URL_RE = /https?:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+\.m3u8?(?:\?[^\s"'<>]*)?/gi;

// 种子点播源（兜底，避免 GitHub API 限流时列表为空）
const SEED_VOD_SOURCES = [
  { name: '量子资源', url: 'https://cj.lziapi.com/api.php/provide/vod' },
  { name: '非凡资源', url: 'https://cj.ffzyapi.com/api.php/provide/vod' },
  { name: '暴风资源', url: 'https://bfzyapi.com/api.php/provide/vod' },
  { name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod' },
  { name: '无尽影视', url: 'https://api.wujinapi.me/api.php/provide/vod' },
  { name: '最大资源', url: 'https://api.zuidapi.com/api.php/provide/vod' },
  { name: '极速资源', url: 'https://jszyapi.com/api.php/provide/vod' },
  { name: '光速资源', url: 'https://api.guangsuapi.com/api.php/provide/vod' },
  { name: '金鹰资源', url: 'https://jinyingzy.com/api.php/provide/vod' },
  { name: '速播资源', url: 'https://subocaiji.com/api.php/provide/vod' },
  { name: 'iKun资源', url: 'https://ikunzyapi.com/api.php/provide/vod' },
  { name: '红牛资源', url: 'https://www.hongniuzy2.com/api.php/provide/vod' },
  { name: '魔都资源', url: 'https://www.mdzyapi.com/api.php/provide/vod' },
  { name: '360资源', url: 'https://360zy.com/api.php/provide/vod' },
  { name: '茅台资源', url: 'https://caiji.maotaizy.cc/api.php/provide/vod' },
  { name: '牛牛资源', url: 'https://api.niuniuzy.me/api.php/provide/vod' },
  { name: '新浪资源', url: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod' },
  { name: '豪华资源', url: 'https://hhzyapi.com/api.php/provide/vod' },
  { name: '优质资源', url: 'https://api.yzzy-api.com/inc/apijson.php' },
  { name: '樱花资源', url: 'https://m3u8.apiyhzy.com/api.php/provide/vod' },
  { name: '天涯资源', url: 'https://tyyszy.com/api.php/provide/vod' },
  { name: '百度云资源', url: 'https://api.apibdzy.com/api.php/provide/vod' },
  { name: '卧龙资源', url: 'https://collect.wolongzy.cc/api.php/provide/vod' },
  { name: '索尼资源', url: 'https://suoniapi.com/api.php/provide/vod' },
  { name: '红牛资源1', url: 'https://www.hongniuzy2.com/api.php/provide/vod/from/hnm3u8' },
  { name: '电影天堂', url: 'http://caiji.dyttzyapi.com/api.php/provide/vod' },
  { name: '快车资源', url: 'https://caiji.kczyapi.com/api.php/provide/vod' },
  { name: '闪电资源', url: 'https://sdzyapi.com/api.php/provide/vod' },
  { name: '虎牙资源', url: 'https://www.huyaapi.com/api.php/provide/vod' },
  { name: '飘零资源', url: 'https://p2100.net/api.php/provide/vod' },
  { name: '魔爪资源', url: 'https://mozhuazy.com/api.php/provide/vod' },
  { name: '爱坤资源2', url: 'https://ikunzyapi.com/api.php/provide/vod/from/ikm3u8' },
  { name: '猫眼资源', url: 'https://api.maoyanapi.top/api.php/provide/vod' },
  { name: '极速资源2', url: 'https://jszyapi.com/api.php/provide/vod/from/jsm3u8' },
  { name: '豆瓣资源', url: 'https://caiji.dbzy.tv/api.php/provide/vod' },
  { name: 'U酷资源', url: 'https://api.ukuapi88.com/api.php/provide/vod' },
  { name: '旺旺短剧', url: 'https://wwzy.tv/api.php/provide/vod' },
  { name: '闪电资源2', url: 'http://sdzyapi.com/api.php/provide/vod' },
  { name: '光速资源2', url: 'http://api.guangsuapi.com/api.php/provide/vod/from/gsm3u8' },
  { name: 'U酷资源2', url: 'https://api.ukuapi.com/api.php/provide/vod' },
  { name: '无尽资源2', url: 'https://api.wujinapi.com/api.php/provide/vod' },
  { name: '最大资源2', url: 'http://zuidazy.me/api.php/provide/vod' },
  { name: '丫丫资源', url: 'https://cj.yayazy.net/api.php/provide/vod' },
  { name: '艾旦影视', url: 'http://lovedan.net/api.php/provide/vod' },
  { name: '奥斯卡资源', url: 'http://aosikazy.com/api.php/provide/vod' },
  { name: '金鹰采集', url: 'https://jyzyapi.com/api.php/provide/vod' },
  { name: '森林资源', url: 'https://slapibf.com/api.php/provide/vod' },
  { name: '魔都采集', url: 'https://caiji.moduapi.cc/api.php/provide/vod' },
  { name: '黑木耳资源', url: 'https://www.heimuer.tv/api.php/provide/vod' },
  { name: '四九资源', url: 'https://49zyw.com/api.php/provide/vod' },
  { name: '飞速资源', url: 'https://www.feisuzyapi.com/api.php/provide/vod' },
  { name: '快看资源', url: 'https://www.kuaikan-api.com/api.php/provide/vod' },
  { name: '海外看资源', url: 'https://haiwaikan.com/api.php/provide/vod' },
];

// 种子直播源（免费公开 FTA 与社区开源直播源）
const SEED_LIVE_SOURCES = [
  { name: '中国大陆公开电视 (iptv-org)', url: 'https://iptv-org.github.io/iptv/countries/cn.m3u' },
  { name: '香港公开电视 (iptv-org)', url: 'https://iptv-org.github.io/iptv/countries/hk.m3u' },
  { name: '台湾公开电视 (iptv-org)', url: 'https://iptv-org.github.io/iptv/countries/tw.m3u' },
  { name: '华语公开电视合集 (iptv-org)', url: 'https://iptv-org.github.io/iptv/languages/zho.m3u' },
  { name: '国际体育公开台 (iptv-org)', url: 'https://iptv-org.github.io/iptv/categories/sports.m3u' },
  { name: '国际新闻公开台 (iptv-org)', url: 'https://iptv-org.github.io/iptv/categories/news.m3u' },
  { name: '国际电影公开台 (iptv-org)', url: 'https://iptv-org.github.io/iptv/categories/movies.m3u' },
  { name: '国际纪录片公开台 (iptv-org)', url: 'https://iptv-org.github.io/iptv/categories/documentary.m3u' },
  { name: '国际娱乐公开台 (iptv-org)', url: 'https://iptv-org.github.io/iptv/categories/entertainment.m3u' },
  { name: '开源直播精选 (YueChan/Live)', url: 'https://raw.githubusercontent.com/YueChan/Live/main/IPTV.m3u' },
  { name: '开源直播精选 (suxuang/myIPTV)', url: 'https://raw.githubusercontent.com/suxuang/myIPTV/main/ipv4.m3u' },
  { name: '开源直播精选 (fanmingming/live)', url: 'https://raw.githubusercontent.com/fanmingming/live/main/tv/m3u/ipv6.m3u' },
  { name: '开源直播精选 (Guovin/iptv-api)', url: 'https://raw.githubusercontent.com/Guovin/iptv-api/gd/output/result.m3u' },
];

function normalizeUrl(raw) {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname)) return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return null;
  }
}

/** 清理采集站 URL 冗余后缀（/from/xxx、/at/xxx、?ac=...），保留干净主入口 */
function cleanVodUrl(raw) {
  const norm = normalizeUrl(raw);
  if (!norm) return null;
  try {
    const u = new URL(norm);
    const cleanPath = u.pathname
      .replace(/\/from\/[^/]+/gi, '')
      .replace(/\/at\/[^/]+/gi, '')
      .replace(/\/+$/, '');
    return `${u.origin}${cleanPath}`;
  } catch {
    return norm;
  }
}

/** 点播源去重主键：忽略 http/https、www. 与 /from/xxx、/at/xxx、query 参数 */
function canonicalVodKey(raw) {
  const cleaned = cleanVodUrl(raw);
  if (!cleaned) return null;
  try {
    const u = new URL(cleaned);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const port = u.port ? `:${u.port}` : '';
    return `${host}${port}${u.pathname.toLowerCase()}`;
  } catch {
    return cleaned.toLowerCase();
  }
}

/** 直播源去重主键：忽略 http/https 协议差异 */
function canonicalLiveKey(raw) {
  const norm = normalizeUrl(raw);
  if (!norm) return null;
  try {
    const u = new URL(norm);
    return `${u.hostname.toLowerCase()}${u.port ? `:${u.port}` : ''}${u.pathname}${u.search}`;
  } catch {
    return norm.toLowerCase();
  }
}

function isBetterSourceName(candidate, existing) {
  const cleanC = (candidate || '').trim();
  const cleanE = (existing || '').trim();
  if (!cleanC) return false;
  if (!cleanE) return true;
  const cGeneric = /^(发现·|发现直播·|社区直播)/.test(cleanC);
  const eGeneric = /^(发现·|发现直播·|社区直播)/.test(cleanE);
  if (eGeneric && !cGeneric) return true;
  if (!eGeneric && cGeneric) return false;
  return false;
}

function urlPreferenceScore(raw) {
  try {
    const u = new URL(raw);
    let score = u.protocol === 'https:' ? 10 : 0;
    if (!/\/(from|at)\//i.test(u.pathname)) score += 5;
    if (!u.search) score += 3;
    if (!/^www\./i.test(u.hostname)) score += 1;
    return score;
  } catch {
    return 0;
  }
}

function githubHeaders() {
  const h = {
    'User-Agent': 'LuminaTV-SourceUpdater/1.0',
    Accept: 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) {
    h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return h;
}

async function fetchJsonSafe(url, timeoutMs = 8000, headers = { 'User-Agent': UA }) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchTextSafe(url, timeoutMs = 8000, headers = { 'User-Agent': UA }) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, 1_500_000);
  } catch {
    return null;
  }
}

/** 1. 从 GitHub 近期活跃 / 高星仓库中广泛发现候选点播源与直播源 */
async function discoverFromGitHub() {
  const vodFound = new Map();
  const liveFound = new Map();
  const sinceDate = new Date(Date.now() - 180 * MS_PER_DAY).toISOString().slice(0, 10);

  const repoQueries = [
    `LibreTV OR MoonTV OR LunaTV OR KatelyaTV pushed:>${sinceDate}`,
    `TVBox vod OR api.php pushed:>${sinceDate} stars:>5`,
    `maccms OR 采集站 OR 影视源 pushed:>${sinceDate}`,
    `TVBox config json stars:>50`,
    `iptv china m3u pushed:>${sinceDate} stars:>10`,
    `iptv live m3u pushed:>${sinceDate} stars:>30`,
    `chinese iptv m3u stars:>50`,
  ];

  const probePaths = [
    'config.json', 'vod.json', 'sources.json', 'tvbox.json', 'api.json', 'box.json',
    'libretv.json', 'moontv.json', 'luna.json', 'README.md',
    'live.m3u', 'iptv.m3u', 'cn.m3u', 'ipv4.m3u', 'index.m3u', 'all.m3u',
    'tv/m3u/ipv6.m3u', 'output/result.m3u', 'dist/iptv.m3u',
  ];

  const seenRawUrls = new Set();
  const candidateFiles = [];
  for (const q of repoQueries) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=15`;
    const data = await fetchJsonSafe(url, 10_000, githubHeaders());
    for (const repo of data?.items || []) {
      const branch = repo.default_branch || 'main';
      const fullName = repo.full_name;
      for (const file of probePaths) {
        const rawUrl = `https://raw.githubusercontent.com/${fullName}/${branch}/${file}`;
        if (seenRawUrls.has(rawUrl)) continue;
        seenRawUrls.add(rawUrl);
        candidateFiles.push({ repo: fullName, rawUrl });
      }
    }
  }

  // 并发限流抓取候选配置文件
  const CONCURRENCY = 12;
  let idx = 0;
  async function worker() {
    while (idx < candidateFiles.length) {
      const item = candidateFiles[idx++];
      const text = await fetchTextSafe(item.rawUrl, 5500);
      if (!text) continue;

      if (item.rawUrl.endsWith('.m3u')) {
        if (text.includes('#EXTM3U') && text.includes('#EXTINF')) {
          const norm = normalizeUrl(item.rawUrl);
          if (norm && !liveFound.has(norm)) {
            liveFound.set(norm, { name: `社区直播 (${item.repo})`, url: norm });
          }
        }
        continue;
      }

      // 优先尝试结构化提取 {"name":"...", "api/url":"https://.../api.php/provide/vod"} 的真实中文源名
      const namedRe = /"name"\s*:\s*"([^"]{2,20})"[^}]{0,160}?"(?:api|url)"\s*:\s*"(https?:\/\/[^"]+(?:api\.php\/provide\/vod|inc\/apijson\.php)[^"]*)"/gi;
      for (const m of text.matchAll(namedRe)) {
        const cleaned = cleanVodUrl(m[2]);
        const key = cleaned ? canonicalVodKey(cleaned) : null;
        if (cleaned && key) {
          const prev = vodFound.get(key);
          if (!prev) {
            vodFound.set(key, { name: m[1].trim(), url: cleaned });
          } else if (isBetterSourceName(m[1], prev.name) || urlPreferenceScore(cleaned) > urlPreferenceScore(prev.url)) {
            vodFound.set(key, {
              name: isBetterSourceName(m[1], prev.name) ? m[1].trim() : prev.name,
              url: urlPreferenceScore(cleaned) > urlPreferenceScore(prev.url) ? cleaned : prev.url,
            });
          }
        }
      }

      // 兜底正则提取所有点播 API 与直播 M3U 链接
      for (const match of text.matchAll(VOD_URL_RE)) {
        const cleaned = cleanVodUrl(match[0]);
        const key = cleaned ? canonicalVodKey(cleaned) : null;
        if (cleaned && key && !vodFound.has(key)) {
          const host = new URL(cleaned).hostname.replace(/^(www|api|cj|caiji|m3u8)\./i, '');
          vodFound.set(key, { name: `发现·${host.split('.')[0]}`, url: cleaned });
        }
      }
      for (const match of text.matchAll(LIVE_URL_RE)) {
        const raw = match[0];
        if (!raw.toLowerCase().endsWith('.m3u')) continue;
        const norm = normalizeUrl(raw);
        const key = norm ? canonicalLiveKey(norm) : null;
        if (norm && key && !liveFound.has(key)) {
          const host = new URL(norm).hostname;
          liveFound.set(key, { name: `发现直播·${host}`, url: norm });
        }
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  return {
    vod: [...vodFound.values()],
    live: [...liveFound.values()],
  };
}

/** 2A. 点播源三轮验证：列表结构/片量 → 播放链含 .m3u8 → 抽检分片可达性 */
async function verifyVodSource(source) {
  const t0 = Date.now();
  const sep = source.url.includes('?') ? '&' : '?';

  // 第 1 轮：ac=list 验结构与片量
  const listData = await fetchJsonSafe(`${source.url}${sep}ac=list`, 7000);
  const total = Number(listData?.total || 0);
  if (!listData || (!total && !(listData.list && listData.list.length))) {
    return { ok: false, reason: 'ac=list 不可达或为空' };
  }
  if (total > 0 && total < 100) {
    return { ok: false, reason: `片量过少 (${total})` };
  }

  // 区分「全站纯成人源」与「含单个伦理/福利分类的综合大站」：
  // 综合站（含主流电影/剧集且成人分类占比 < 35%）保持 isAdult: false，让常规电影正常参与搜索，
  // 其偶发伦理条目由搜索端按「不看 / 全看 / 仅成人」实时归类；纯成人站则打 isAdult: true 单独管控。
  const classList = (listData.class || []).map((c) => String(c.type_name || '').trim()).filter(Boolean);
  const classNames = classList.join(' ');
  const hasMainstreamClass = classList.some(
    (name) => !ADULT_RE.test(name) && /电影|连续剧|国产剧|电视剧|动漫|综艺|纪录片|动作片|喜剧片|科幻片/.test(name)
  );
  const adultClassCount = classList.filter((name) => ADULT_RE.test(name)).length;
  const adultRatio = classList.length > 0 ? adultClassCount / classList.length : 0;
  const isAdult =
    ADULT_RE.test(source.name) ||
    ADULT_HOST_RE.test(source.url) ||
    (!hasMainstreamClass && adultClassCount > 0) ||
    adultRatio >= 0.35;

  // 第 2 轮：ac=videolist&pg=1 验存在真实 .m3u8 播放链（收集最多 3 条候选样本）
  const detailData = await fetchJsonSafe(`${source.url}${sep}ac=videolist&pg=1`, 8000);
  const vods = Array.isArray(detailData?.list) ? detailData.list : [];
  const sampleM3u8s = [];
  const sampleTitles = [];
  for (const v of vods) {
    if (v.vod_name && sampleTitles.length < 3) sampleTitles.push(String(v.vod_name));
    if (sampleM3u8s.length < 3 && typeof v.vod_play_url === 'string') {
      const m = v.vod_play_url.match(/https?:\/\/[^$#\s]+\.m3u8(?:\?[^$#\s]*)?/i);
      if (m && !sampleM3u8s.includes(m[0])) sampleM3u8s.push(m[0]);
    }
  }
  if (sampleM3u8s.length === 0) {
    return { ok: false, reason: '未检测到可播 .m3u8 地址' };
  }

  // 第 3 轮：携带源站 Referer 依次抽检最多 3 条 m3u8；
  // 若源站片库 >= 5000 且前两轮结构完全健康，但 CDN 对机房 IP 返回 403 防盗链，仍予以收录（客户端直连可播）
  const originRef = `${new URL(source.url).origin}/`;
  let playable = false;
  let cdn403 = false;
  for (const m3u8Url of sampleM3u8s) {
    try {
      const r = await fetch(m3u8Url, {
        headers: { 'User-Agent': UA, Referer: originRef },
        signal: AbortSignal.timeout(5500),
      });
      if (r.ok) {
        const txt = await r.text();
        if (txt.includes('#EXTM3U')) {
          playable = true;
          break;
        }
      } else if (r.status === 403) {
        cdn403 = true;
      }
    } catch { /* 继续试下一条 */ }
  }
  if (!playable && !(cdn403 && total >= 5000)) {
    return { ok: false, reason: '样本 m3u8 不可达或非有效清单' };
  }

  const ms = Date.now() - t0;
  return {
    ok: true,
    ms,
    total,
    isAdult,
    sampleTitles,
    hasCommentary: /解说/.test(classNames),
  };
}

/** 2B. 直播源两轮验证：M3U 解析频道数 → 抽样并发测活 6 个频道 */
async function verifyLiveSource(source) {
  const t0 = Date.now();
  const text = await fetchTextSafe(source.url, 10_000);
  if (!text || !text.includes('#EXTM3U')) {
    return { ok: false, reason: '非有效 M3U 清单' };
  }

  const urls = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && /^https?:\/\//i.test(trimmed)) {
      urls.push(trimmed);
    }
  }
  if (urls.length < 10) {
    return { ok: false, reason: `频道数过少 (${urls.length})` };
  }

  // 均匀抽样 6 个频道测活
  const sampleCount = Math.min(6, urls.length);
  const step = Math.max(1, Math.floor(urls.length / sampleCount));
  const samples = Array.from({ length: sampleCount }, (_, i) => urls[i * step]);

  let alive = 0;
  await Promise.all(
    samples.map(async (u) => {
      try {
        const res = await fetch(u, {
          method: 'GET',
          headers: { 'User-Agent': UA, Range: 'bytes=0-1024' },
          signal: AbortSignal.timeout(4500),
        });
        if (res.ok || res.status === 206) alive++;
      } catch {
        /* 单个频道超时忽略 */
      }
    })
  );

  const passRate = alive / samples.length;
  if (passRate < 0.25) {
    return { ok: false, reason: `抽样存活率过低 (${alive}/${samples.length})` };
  }

  return {
    ok: true,
    ms: Date.now() - t0,
    channelCount: urls.length,
    aliveSample: `${alive}/${samples.length}`,
  };
}

/** 3. 可选大模型辅助：给新发现的「发现·xxx」源生成更规范的中文名（未配 Key 时直接跳过） */
async function enrichNamesWithLLM(entries) {
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey || entries.length === 0) return;

  const baseUrl = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';
  const prompt = entries
    .map((e, i) => `${i}. url=${e.url} samples=${(e.sampleTitles || []).join('/')}`)
    .join('\n');

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content:
              '你是影视接口命名助手。根据每个接口域名与样本片名，返回一个 JSON 数组，每项包含 index 和简洁的中文源名称（4-8字，例如“量子资源”、“樱花动漫”）。只输出纯 JSON 数组。',
          },
          { role: 'user', content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return;
    const mapped = JSON.parse(jsonMatch[0]);
    for (const row of mapped) {
      if (typeof row?.index === 'number' && typeof row?.name === 'string' && entries[row.index]) {
        entries[row.index].name = row.name.trim().slice(0, 16);
      }
    }
  } catch {
    // LLM 辅助失败不影响主流程
  }
}

async function loadLedger() {
  try {
    const raw = await fs.readFile(LEDGER_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return isEncryptedEnvelope(parsed) ? decryptEnvelope(parsed) : parsed;
  } catch {
    return { updatedAt: null, vod: {}, live: {} };
  }
}

/** 更新 7 天健康账本：成功则清零连续失败天数；连续失败 >= 7 天自动淘汰 */
function updateLedgerEntry(prev, name, url, check, now) {
  if (check.ok) {
    const chosenName = isBetterSourceName(name, prev?.name) ? name : (prev?.name || name);
    return {
      name: chosenName,
      url,
      isAdult: Boolean(check.isAdult),
      hasCommentary: Boolean(check.hasCommentary),
      total: check.total ?? check.channelCount ?? prev?.total ?? 0,
      avgMs: prev?.avgMs ? Math.round(prev.avgMs * 0.5 + check.ms * 0.5) : check.ms,
      firstSeenAt: prev?.firstSeenAt || now,
      lastOkAt: now,
      firstFailAt: null,
      consecutiveFailDays: 0,
      retired: false,
      lastError: null,
    };
  }

  const firstFailAt = prev?.firstFailAt || now;
  const failDays = Math.floor((now - firstFailAt) / MS_PER_DAY);
  const retired = Boolean(prev?.retired) || failDays >= RETIRE_AFTER_DAYS;

  return {
    name: prev?.name || name,
    url,
    isAdult: Boolean(prev?.isAdult),
    hasCommentary: Boolean(prev?.hasCommentary),
    total: prev?.total ?? 0,
    avgMs: prev?.avgMs ?? 0,
    firstSeenAt: prev?.firstSeenAt || now,
    lastOkAt: prev?.lastOkAt || null,
    firstFailAt,
    consecutiveFailDays: failDays,
    retired,
    lastError: check.reason || '探测失败',
  };
}

async function runPool(items, concurrency, fn) {
  const out = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

async function main() {
  const now = Date.now();
  await fs.mkdir(SOURCES_DIR, { recursive: true });
  const ledger = await loadLedger();

  console.log('[1/4] 正在从 GitHub 检索近期活跃/高星仓库中的候选源...');
  const discovered = await discoverFromGitHub();
  console.log(`      GitHub 发现候选：点播 ${discovered.vod.length} 个，直播 ${discovered.live.length} 个`);

  // 1) 按主域收敛老账本：若同一站点曾存过多个冗余后缀（如 /from/xxx、?ac=list），合并为最干净的一条并继承健康状态
  const dedupedLedgerVod = {};
  for (const entry of Object.values(ledger.vod || {})) {
    const cleanUrl = cleanVodUrl(entry.url);
    const key = cleanUrl ? canonicalVodKey(cleanUrl) : null;
    if (!cleanUrl || !key) continue;
    const prev = dedupedLedgerVod[key];
    if (!prev) {
      dedupedLedgerVod[key] = { ...entry, url: cleanUrl };
      continue;
    }
    const betterName = isBetterSourceName(entry.name, prev.name) ? entry.name : prev.name;
    const betterUrl = urlPreferenceScore(cleanUrl) > urlPreferenceScore(prev.url);
    const preferEntry =
      Boolean(prev.retired) && !entry.retired ? true : betterUrl;
    dedupedLedgerVod[key] = {
      ...(preferEntry ? entry : prev),
      url: betterUrl ? cleanUrl : prev.url,
      name: betterName,
      isAdult: Boolean(prev.isAdult || entry.isAdult),
      hasCommentary: Boolean(prev.hasCommentary || entry.hasCommentary),
      lastOkAt: Math.max(prev.lastOkAt || 0, entry.lastOkAt || 0) || null,
      retired: Boolean(prev.retired && entry.retired),
    };
  }
  ledger.vod = Object.fromEntries(Object.values(dedupedLedgerVod).map((e) => [e.url, e]));

  const dedupedLedgerLive = {};
  for (const entry of Object.values(ledger.live || {})) {
    const norm = normalizeUrl(entry.url);
    const key = norm ? canonicalLiveKey(norm) : null;
    if (!norm || !key) continue;
    const prev = dedupedLedgerLive[key];
    if (!prev || urlPreferenceScore(norm) > urlPreferenceScore(prev.url)) {
      dedupedLedgerLive[key] = {
        ...entry,
        url: norm,
        name: prev && isBetterSourceName(prev.name, entry.name) ? prev.name : entry.name,
      };
    }
  }
  ledger.live = Object.fromEntries(Object.values(dedupedLedgerLive).map((e) => [e.url, e]));

  // 2) 老源（账本活跃）+ 种子源全量优先验证（不设上限截断）；GitHub 新发现源按配额追加
  const vodMap = new Map();
  const retiredVodKeys = new Set(
    Object.values(ledger.vod).filter((v) => v.retired).map((v) => canonicalVodKey(v.url)).filter(Boolean)
  );
  for (const s of [...Object.values(ledger.vod || {}), ...SEED_VOD_SOURCES]) {
    const url = cleanVodUrl(s.url);
    const key = url ? canonicalVodKey(url) : null;
    if (!url || !key || retiredVodKeys.has(key)) continue;
    const existing = vodMap.get(key);
    if (!existing) {
      vodMap.set(key, { name: s.name, url });
    } else if (isBetterSourceName(s.name, existing.name)) {
      vodMap.set(key, { ...existing, name: s.name });
    }
  }
  let addedNewVod = 0;
  for (const s of discovered.vod) {
    if (addedNewVod >= 120) break;
    const url = cleanVodUrl(s.url);
    const key = url ? canonicalVodKey(url) : null;
    if (!url || !key || retiredVodKeys.has(key)) continue;
    if (!vodMap.has(key)) {
      vodMap.set(key, { name: s.name, url });
      addedNewVod++;
    } else {
      const existing = vodMap.get(key);
      if (isBetterSourceName(s.name, existing.name)) {
        vodMap.set(key, { ...existing, name: s.name });
      }
    }
  }

  const liveMap = new Map();
  const retiredLiveKeys = new Set(
    Object.values(ledger.live).filter((l) => l.retired).map((l) => canonicalLiveKey(l.url)).filter(Boolean)
  );
  for (const s of [...Object.values(ledger.live || {}), ...SEED_LIVE_SOURCES]) {
    const url = normalizeUrl(s.url);
    const key = url ? canonicalLiveKey(url) : null;
    if (!url || !key || retiredLiveKeys.has(key)) continue;
    const existing = liveMap.get(key);
    if (!existing) {
      liveMap.set(key, { name: s.name, url });
    } else if (isBetterSourceName(s.name, existing.name)) {
      liveMap.set(key, { ...existing, name: s.name });
    }
  }
  let addedNewLive = 0;
  for (const s of discovered.live) {
    if (addedNewLive >= 50) break;
    const url = normalizeUrl(s.url);
    const key = url ? canonicalLiveKey(url) : null;
    if (!url || !key || retiredLiveKeys.has(key)) continue;
    if (!liveMap.has(key)) {
      liveMap.set(key, { name: s.name, url });
      addedNewLive++;
    }
  }

  const vodCandidates = [...vodMap.values()];
  const liveCandidates = [...liveMap.values()];

  console.log(`[2/4] 多轮验证点播源 (${vodCandidates.length} 个)...`);
  const vodResults = await runPool(vodCandidates, 10, async (s) => ({
    source: s,
    check: await verifyVodSource(s),
  }));

  console.log(`[3/4] 多轮验证直播源 (${liveCandidates.length} 个)...`);
  const liveResults = await runPool(liveCandidates, 8, async (s) => ({
    source: s,
    check: await verifyLiveSource(s),
  }));

  // 写入健康度账本（7 天连续失败自动淘汰）
  const newlyNamedVod = [];
  for (const { source, check } of vodResults) {
    const prev = ledger.vod[source.url];
    const updated = updateLedgerEntry(prev, source.name, source.url, check, now);
    // 首次发现即失败的不入库，避免垃圾 URL 污染账本
    if (!prev && !check.ok) continue;
    ledger.vod[source.url] = updated;
    if (check.ok && updated.name.startsWith('发现·')) {
      newlyNamedVod.push({ ...updated, sampleTitles: check.sampleTitles });
    }
  }

  for (const { source, check } of liveResults) {
    const prev = ledger.live[source.url];
    const updated = updateLedgerEntry(prev, source.name, source.url, check, now);
    if (!prev && !check.ok) continue;
    ledger.live[source.url] = updated;
  }

  if (newlyNamedVod.length > 0 && process.env.LLM_API_KEY) {
    console.log(`[3.5/4] 使用可选大模型润色 ${newlyNamedVod.length} 个新发现源名称...`);
    await enrichNamesWithLLM(newlyNamedVod);
    for (const item of newlyNamedVod) {
      if (ledger.vod[item.url]) ledger.vod[item.url].name = item.name;
    }
  }

  ledger.updatedAt = new Date(now).toISOString();

  // 生成对外订阅列表（排除已淘汰源；保留所有可用常规源及带 isAdult: true 标记的成人/含伦理分类源）
  const activeVod = Object.values(ledger.vod)
    .filter((v) => !v.retired && v.lastOkAt)
    .sort((a, b) => (a.avgMs || 99999) - (b.avgMs || 99999));

  const activeLive = Object.values(ledger.live)
    .filter((l) => !l.retired && l.lastOkAt)
    .sort((a, b) => (a.avgMs || 99999) - (b.avgMs || 99999));

  const retiredVod = Object.values(ledger.vod).filter((v) => v.retired);
  const retiredLive = Object.values(ledger.live).filter((l) => l.retired);

  const sourceListPayload = {
    name: 'LibreTV-SourceList',
    version: 2,
    updatedAt: ledger.updatedAt,
    sources: activeVod.map((v, i) => ({
      key: `auto_${i + 1}`,
      name: v.name,
      url: v.url,
      detail: new URL(v.url).origin,
      isAdult: Boolean(v.isAdult),
    })),
    liveSources: activeLive.map((l) => ({
      name: l.name,
      url: l.url,
    })),
  };

  const reportLines = [
    `# 光影 · LuminaTV 每日源巡检报告`,
    ``,
    `- 更新时间：\`${ledger.updatedAt}\``,
    `- 伦理/成人向源标记：**全部保留（自动标注 \`isAdult: true\` 交由客户端偏好控制）**`,
    `- 活跃点播源：**${activeVod.length}** 个（已淘汰连续 ${RETIRE_AFTER_DAYS} 天失败源：${retiredVod.length} 个）`,
    `- 活跃公开直播源：**${activeLive.length}** 个（已淘汰连续 ${RETIRE_AFTER_DAYS} 天失败源：${retiredLive.length} 个）`,
    `- 订阅地址：直接将本仓库 \`sources/lumina-sources.json\` 的 Raw 链接填入「设置 → 订阅」即可每日自动同步。`,
    ``,
    `## 活跃点播源（按实测延迟排序）`,
    `| 名称 | 延迟 | 片量 | 影视解说 | 状态 |`,
    `| :--- | :---: | :---: | :---: | :--- |`,
    ...activeVod.map(
      (v) =>
        `| ${v.name} | ${v.avgMs || '-'}ms | ${v.total || '-'} | ${v.hasCommentary ? '✅' : '-'} | ${
          v.consecutiveFailDays > 0 ? `⚠️ 连续失败 ${v.consecutiveFailDays} 天` : '🟢 正常'
        } |`
    ),
    ``,
    `## 活跃直播源`,
    `| 名称 | 延迟 | 频道数 | 状态 |`,
    `| :--- | :---: | :---: | :--- |`,
    ...activeLive.map(
      (l) =>
        `| ${l.name} | ${l.avgMs || '-'}ms | ${l.total || '-'} | ${
          l.consecutiveFailDays > 0 ? `⚠️ 连续失败 ${l.consecutiveFailDays} 天` : '🟢 正常'
        } |`
    ),
    ``,
  ];

  await fs.writeFile(LEDGER_PATH, JSON.stringify(encryptEnvelope(ledger, ledger.updatedAt), null, 2), 'utf8');
  await fs.writeFile(
    OUTPUT_JSON_PATH,
    JSON.stringify(encryptEnvelope(sourceListPayload, ledger.updatedAt), null, 2),
    'utf8'
  );
  await fs.writeFile(REPORT_MD_PATH, reportLines.join('\n'), 'utf8');

  console.log(
    `[4/4] 巡检完成！活跃点播源 ${activeVod.length} 个，活跃直播源 ${activeLive.length} 个，已加密输出至 sources/lumina-sources.json`
  );
}

main().catch((err) => {
  console.error('源自动巡检失败:', err);
  process.exit(1);
});
