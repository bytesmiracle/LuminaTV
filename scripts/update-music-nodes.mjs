#!/usr/bin/env node
/**
 * 每日巡检公开 Meting 音乐解析节点与在线广播电台，剔除失效源、补充最新可用电台，
 * 按延迟排序写入 sources/music-nodes.json。
 * 仅巡检纯 JSON URL 配置，不执行任何第三方脚本，安全合规。
 */
import fs from 'node:fs';
import path from 'node:path';

const CANDIDATE_METING_NODES = [
  'https://api.injahow.cn/meting/',
  'https://api.qijieya.cn/meting/',
  'https://api.i-meto.com/meting/api',
  'https://meting.qjqq.cn/',
  'https://meting-api.vercel.app/api',
];

const SEED_RADIO_STATIONS = [
  { id: 'radio_891_hd', name: '891 线上音乐台 · 192K 高清', artist: '华语流行', album: '高清 AAC · 全天流行金曲', directUrl: 'https://live.fm891.net/192k.aac' },
  { id: 'radio_asiafm_hd', name: 'AsiaFM 亚洲音乐台', artist: '亚洲热播', album: '华语 / 欧美 / 日韩流行金曲', directUrl: 'http://asiafm.hk:8000/asiahd' },
  { id: 'radio_asiafm_yue', name: 'AsiaFM 亚洲粤语台', artist: '粤语金曲', album: '港乐经典 · 粤语流行精选', directUrl: 'http://yyt.asiafm.net:8000/asiafm' },
  { id: 'radio_gd_music', name: '广东音乐之声 FM99.3', artist: '城市音乐台', album: '华南人气音乐广播 · 流行与粤语', directUrl: 'https://lhttp.qtfm.cn/live/1260/64k.mp3' },
  { id: 'radio_sh_947', name: '上海经典 947 · FM94.7', artist: '古典与经典', album: '经典音乐广播 · 优雅精选', directUrl: 'https://lhttp.qtfm.cn/live/267/64k.mp3' },
  { id: 'radio_cd_946', name: '成都经典 946', artist: '城市音乐台', album: '怀旧金曲与经典流行', directUrl: 'https://lhttp.qtfm.cn/live/4886/64k.mp3' },
  { id: 'radio_liangguang', name: '两广之声音乐台', artist: '粤语流行', album: '粤语老歌与流行金曲', directUrl: 'https://lhttp.qtfm.cn/live/20500149/64k.mp3' },
  { id: 'radio_huaiji', name: '怀集音乐之声', artist: '流行音乐', album: '华语热歌与经典金曲', directUrl: 'https://lhttp.qingting.fm/live/4804/64k.mp3' },
  { id: 'radio_morning', name: '清晨音乐台', artist: '舒缓轻快', album: '早安唤醒 · 轻快华语好歌', directUrl: 'https://lhttp.qingting.fm/live/4915/64k.mp3' },
  { id: 'radio_cn_hit', name: '华语音乐新歌台', artist: '华语流行', album: '全天华语新歌与热门单曲', directUrl: 'https://lhttp.qtfm.cn/live/15318703/64k.mp3' },
  { id: 'radio_cn_chill', name: '轻音乐与工作专注台', artist: '轻音乐', album: '纯音乐 / 学习办公 / 舒缓减压', directUrl: 'https://lhttp.qtfm.cn/live/4969/64k.mp3' },
  { id: 'radio_tw_classical', name: '古典音乐台 FM97.7 · 192K', artist: '古典乐', album: '高清交响与钢琴古典乐', directUrl: 'http://59.120.88.155:8000/live.mp3' },
  { id: 'radio_classical_50', name: '50 首经典古典音乐', artist: '古典乐', album: '世界名曲精选循环', directUrl: 'https://lhttp-hw.qtfm.cn/live/5022308/64k.mp3' },
  { id: 'radio_night_hk', name: '夜空传情音乐台 · 160K', artist: '深夜情歌', album: '深夜陪伴 · 经典华语与粤语情歌', directUrl: 'http://procyon.shoutca.st:8492/listen.mp3' },
  { id: 'radio_hardbest', name: 'HardBestFM 电子节拍 · 192K', artist: '电子舞曲', album: '高能电子节拍 · 运动提神', directUrl: 'https://fm.hardbest.cn/listen/hardcore/radio.mp3' },
  { id: 'radio_cnr1', name: 'CNR-1 中国之声', artist: '新闻资讯', album: '中央人民广播电台综合新闻', directUrl: 'https://lhttp.qtfm.cn/live/15318317/64k.mp3' },
  { id: 'radio_ah_story', name: '安徽小说评书广播', artist: '有声评书', album: '经典评书与长篇小说连播', directUrl: 'https://lhttp.qtfm.cn/live/1951/64k.mp3' },
  { id: 'radio_deyunshe', name: '德云社相声合集台', artist: '曲艺相声', album: '经典相声段子全天连播', directUrl: 'https://proxy.breezeradio.com.cn/proxy/audio?url=https%3A%2F%2Fstream.zeno.fm%2Fyqawwmweq8mtv' },
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const OUT_PATH = path.resolve(process.cwd(), 'sources/music-nodes.json');

async function probeMetingNode(base) {
  const sep = base.includes('?') ? '&' : '?';
  const url = `${base}${sep}server=netease&type=playlist&id=3778678`;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return { base, ok: false, latency: 99999 };
    const data = await res.json();
    if (!Array.isArray(data) || data.length < 5) {
      return { base, ok: false, latency: 99999 };
    }
    const valid = data.some((x) => x && (x.name || x.title) && typeof x.url === 'string' && /^https?:\/\//.test(x.url));
    return { base, ok: valid, latency: Date.now() - started };
  } catch {
    return { base, ok: false, latency: 99999 };
  }
}

async function probeRadioStation(station) {
  const url = station.directUrl;
  if (!url || !/^https?:\/\//.test(url) || /\.m3u8(\?|$)/i.test(url)) {
    return { station, ok: false, latency: 99999 };
  }
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(5500),
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !res.body || !/audio|mpeg|aac|ogg|octet/i.test(ct)) {
      res.body?.cancel?.().catch(() => {});
      return { station, ok: false, latency: 99999 };
    }
    const reader = res.body.getReader();
    const { value } = await reader.read();
    reader.cancel().catch(() => {});
    const ok = Boolean(value && value.length > 0);
    return { station, ok, latency: Date.now() - started };
  } catch {
    return { station, ok: false, latency: 99999 };
  }
}

async function discoverRadioBrowserStations() {
  const hosts = ['https://de1.api.radio-browser.info', 'https://fi1.api.radio-browser.info'];
  const queries = [
    'countrycode=CN&hidebroken=true&order=clickcount&reverse=true&limit=25',
    'countrycode=HK&hidebroken=true&order=clickcount&reverse=true&limit=8',
    'countrycode=TW&hidebroken=true&order=clickcount&reverse=true&limit=10',
  ];
  const discovered = [];
  for (const q of queries) {
    for (const host of hosts) {
      try {
        const res = await fetch(`${host}/json/stations/search?${q}`, {
          headers: { 'User-Agent': 'LuminaTV-Updater/1.2' },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) continue;
        const rows = await res.json();
        if (!Array.isArray(rows)) continue;
        for (const r of rows) {
          const url = String(r.url_resolved || r.url || '').trim();
          const name = String(r.name || '').trim();
          if (!url || !name || !/^https?:\/\//.test(url) || /\.m3u8(\?|$)/i.test(url)) continue;
          // 过滤过长或明显乱码/敏感词电台
          if (name.length > 42 || /政治|法轮|新唐人|自由亚洲|VOA|RFA/i.test(name)) continue;
          discovered.push({
            id: `rb_${String(r.stationuuid || '').slice(0, 10) || discovered.length}`,
            name,
            artist: r.countrycode === 'HK' ? '港乐电台' : r.countrycode === 'TW' ? '台湾电台' : '华语电台',
            album: r.bitrate ? `${r.bitrate}K 在线广播` : '24小时在线广播',
            directUrl: url,
          });
        }
        break;
      } catch {
        // try next mirror
      }
    }
  }
  return discovered;
}

async function main() {
  const metingResults = await Promise.all(CANDIDATE_METING_NODES.map(probeMetingNode));
  const aliveMeting = metingResults.filter((r) => r.ok).sort((a, b) => a.latency - b.latency);
  for (const r of metingResults) {
    console.log(`[meting] ${r.ok ? 'OK' : 'FAIL'} (${r.latency}ms) ${r.base}`);
  }

  let existing = {
    metingNodes: ['https://api.injahow.cn/meting/', 'https://api.qijieya.cn/meting/'],
    radioStations: SEED_RADIO_STATIONS,
  };
  try {
    existing = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
  } catch { /* ignore */ }

  const discovered = await discoverRadioBrowserStations();
  const seenUrl = new Set();
  const allRadioCandidates = [];
  for (const st of [...SEED_RADIO_STATIONS, ...(existing.radioStations || []), ...discovered]) {
    if (!st?.directUrl || seenUrl.has(st.directUrl)) continue;
    seenUrl.add(st.directUrl);
    allRadioCandidates.push(st);
  }

  // 分批并发测活，避免过多连接拥塞
  const aliveRadios = [];
  const batchSize = 12;
  for (let i = 0; i < allRadioCandidates.length; i += batchSize) {
    const batch = allRadioCandidates.slice(i, i + batchSize);
    const res = await Promise.all(batch.map(probeRadioStation));
    for (const r of res) {
      if (r.ok) aliveRadios.push(r);
    }
  }

  aliveRadios.sort((a, b) => a.latency - b.latency);
  const seedUrls = new Set(SEED_RADIO_STATIONS.map((s) => s.directUrl));
  const aliveSeedUrls = new Set(
    aliveRadios.filter((r) => seedUrls.has(r.station.directUrl)).map((r) => r.station.directUrl)
  );
  // 精选种子台（含国内蜻蜓 FM / 中央广播电台等）始终保底保留，避免 GitHub 海外机房因地域超时误删国内常用台：
  // 实测通过的种子台排最前 → 其余保底种子台紧随其后 → 新发现且测活通过的扩展台按延迟补足至 36 个
  const retainedSeeds = [
    ...aliveRadios.filter((r) => seedUrls.has(r.station.directUrl)).map((r) => r.station),
    ...SEED_RADIO_STATIONS.filter((s) => !aliveSeedUrls.has(s.directUrl)),
  ];
  const extraVerified = aliveRadios
    .filter((r) => !seedUrls.has(r.station.directUrl))
    .map((r) => r.station);
  const sortedFinalRadios = [...retainedSeeds, ...extraVerified]
    .slice(0, 36)
    .map((st) => ({
      id: st.id,
      name: st.name,
      artist: st.artist || '在线电台',
      album: st.album || '在线广播',
      directUrl: st.directUrl,
    }));

  console.log(
    `[radio] verified ${aliveRadios.length}/${allRadioCandidates.length} alive, kept ${sortedFinalRadios.length} (seeds=${retainedSeeds.length}, extra=${Math.max(0, sortedFinalRadios.length - retainedSeeds.length)})`
  );

  const nextMeting = aliveMeting.length > 0 ? aliveMeting.map((a) => a.base) : existing.metingNodes;
  const nextRadios = sortedFinalRadios.length >= 5 ? sortedFinalRadios : (existing.radioStations || SEED_RADIO_STATIONS);

  const payload = {
    version: 2,
    updatedAt: new Date().toISOString(),
    metingNodes: nextMeting,
    radioStations: nextRadios,
    notes: 'Auto-verified public Meting nodes & online radio stations for LuminaTV music hall.',
  };
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[music-nodes] saved ${nextMeting.length} meting nodes + ${nextRadios.length} radio stations to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
