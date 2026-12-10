'use client';

import {
  mapPlatformToLxSource,
  type LxSourceScript,
  type MusicTrack,
} from './music-providers';
import type { MusicQuality } from './music-store';

export interface LxTestResult {
  ok: boolean;
  supportedSources: string[];
  resolvedUrl?: string;
  latencyMs: number;
  error?: string;
}

const SANDBOX_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
(function() {
  var INSTANCE_ID = '';
  var handlers = { request: null, inited: null, updateAlert: null };
  var pendingHttp = new Map();
  var httpSeq = 0;

  function toUtf8Bytes(str) {
    return new TextEncoder().encode(String(str == null ? '' : str));
  }
  function fromUtf8Bytes(bytes) {
    return new TextDecoder().decode(bytes);
  }
  function toBytes(input, encoding) {
    if (input instanceof Uint8Array) return input;
    if (Array.isArray(input)) return new Uint8Array(input);
    var s = String(input == null ? '' : input);
    var enc = (encoding || 'utf8').toLowerCase();
    if (enc === 'hex') {
      var arr = new Uint8Array(Math.floor(s.length / 2));
      for (var i = 0; i < arr.length; i++) arr[i] = parseInt(s.substr(i * 2, 2), 16) || 0;
      return arr;
    }
    if (enc === 'base64') {
      var bin = atob(s);
      var b = new Uint8Array(bin.length);
      for (var j = 0; j < bin.length; j++) b[j] = bin.charCodeAt(j);
      return b;
    }
    return toUtf8Bytes(s);
  }
  function bufToString(buf, format) {
    var bytes = toBytes(buf);
    var fmt = (format || 'utf8').toLowerCase();
    if (fmt === 'hex') {
      var h = '';
      for (var i = 0; i < bytes.length; i++) h += bytes[i].toString(16).padStart(2, '0');
      return h;
    }
    if (fmt === 'base64') {
      var s = '';
      for (var j = 0; j < bytes.length; j++) s += String.fromCharCode(bytes[j]);
      return btoa(s);
    }
    return fromUtf8Bytes(bytes);
  }

  // 标准轻量 MD5（兼容洛雪音源脚本签名计算）
  function md5(str) {
    function cmn(q, a, b, x, s, t) {
      a = (a + q + x + t) | 0;
      return (((a << s) | (a >>> (32 - s))) + b) | 0;
    }
    function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t); }
    function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t); }
    function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
    function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t); }
    function md5cycle(x, k) {
      var a = x[0], b = x[1], c = x[2], d = x[3];
      a = ff(a, b, c, d, k[0], 7, -680876936); d = ff(d, a, b, c, k[1], 12, -389564586); c = ff(c, d, a, b, k[2], 17, 606105819); b = ff(b, c, d, a, k[3], 22, -1044525330);
      a = ff(a, b, c, d, k[4], 7, -176418897); d = ff(d, a, b, c, k[5], 12, 1200080426); c = ff(c, d, a, b, k[6], 17, -1473231341); b = ff(b, c, d, a, k[7], 22, -45705983);
      a = ff(a, b, c, d, k[8], 7, 1770035416); d = ff(d, a, b, c, k[9], 12, -1958414417); c = ff(c, d, a, b, k[10], 17, -42063); b = ff(b, c, d, a, k[11], 22, -1990404162);
      a = ff(a, b, c, d, k[12], 7, 1804603682); d = ff(d, a, b, c, k[13], 12, -40341101); c = ff(c, d, a, b, k[14], 17, -1502002290); b = ff(b, c, d, a, k[15], 22, 1236535329);
      a = gg(a, b, c, d, k[1], 5, -165796510); d = gg(d, a, b, c, k[6], 9, -1069501632); c = gg(c, d, a, b, k[11], 14, 643717713); b = gg(b, c, d, a, k[0], 20, -373897302);
      a = gg(a, b, c, d, k[5], 5, -701558691); d = gg(d, a, b, c, k[10], 9, 38016083); c = gg(c, d, a, b, k[15], 14, -660478335); b = gg(b, c, d, a, k[4], 20, -405537848);
      a = gg(a, b, c, d, k[9], 5, 568446438); d = gg(d, a, b, c, k[14], 9, -1019803690); c = gg(c, d, a, b, k[3], 14, -187363961); b = gg(b, c, d, a, k[8], 20, 1163531501);
      a = gg(a, b, c, d, k[13], 5, -1444681467); d = gg(d, a, b, c, k[2], 9, -51403784); c = gg(c, d, a, b, k[7], 14, 1735328473); b = gg(b, c, d, a, k[12], 20, -1926607734);
      a = hh(a, b, c, d, k[5], 4, -378558); d = hh(d, a, b, c, k[8], 11, -2022574463); c = hh(c, d, a, b, k[11], 16, 1839030562); b = hh(b, c, d, a, k[14], 23, -35309556);
      a = hh(a, b, c, d, k[1], 4, -1530992060); d = hh(d, a, b, c, k[4], 11, 1272893353); c = hh(c, d, a, b, k[7], 16, -155497632); b = hh(b, c, d, a, k[10], 23, -1094730640);
      a = hh(a, b, c, d, k[13], 4, 681279174); d = hh(d, a, b, c, k[0], 11, -358537222); c = hh(c, d, a, b, k[3], 16, -722521979); b = hh(b, c, d, a, k[6], 23, 76029189);
      a = hh(a, b, c, d, k[9], 4, -640364487); d = hh(d, a, b, c, k[12], 11, -421815835); c = hh(c, d, a, b, k[15], 16, 530742520); b = hh(b, c, d, a, k[2], 23, -995338651);
      a = ii(a, b, c, d, k[0], 6, -198630844); d = ii(d, a, b, c, k[7], 10, 1126891415); c = ii(c, d, a, b, k[14], 15, -1416354905); b = ii(b, c, d, a, k[5], 21, -57434055);
      a = ii(a, b, c, d, k[12], 6, 1700485571); d = ii(d, a, b, c, k[3], 10, -1894986606); c = ii(c, d, a, b, k[10], 15, -1051523); b = ii(b, c, d, a, k[1], 21, -2054922799);
      a = ii(a, b, c, d, k[8], 6, 1873313359); d = ii(d, a, b, c, k[15], 10, -30611744); c = ii(c, d, a, b, k[6], 15, -1560198380); b = ii(b, c, d, a, k[13], 21, 1309151649);
      a = ii(a, b, c, d, k[4], 6, -145523070); d = ii(d, a, b, c, k[11], 10, -1120210379); c = ii(c, d, a, b, k[2], 15, 718787259); b = ii(b, c, d, a, k[9], 21, -343485551);
      x[0] = (x[0] + a) | 0; x[1] = (x[1] + b) | 0; x[2] = (x[2] + c) | 0; x[3] = (x[3] + d) | 0;
    }
    var bytes = toUtf8Bytes(str);
    var n = bytes.length;
    var state = [1732584193, -271733879, -1732584194, 271733878];
    var tail = new Array(16).fill(0);
    var i;
    for (i = 64; i <= n; i += 64) {
      var blk = [];
      for (var j = i - 64; j < i; j += 4) blk.push(bytes[j] + (bytes[j+1] << 8) + (bytes[j+2] << 16) + (bytes[j+3] << 24));
      md5cycle(state, blk);
    }
    for (var k = 0; k < n - (i - 64); k++) tail[k >> 2] |= bytes[i - 64 + k] << ((k % 4) << 3);
    var rem = n - (i - 64);
    tail[rem >> 2] |= 0x80 << ((rem % 4) << 3);
    if (rem > 55) { md5cycle(state, tail); tail.fill(0); }
    tail[14] = n * 8;
    md5cycle(state, tail);
    var hex = '';
    for (var t = 0; t < 4; t++) {
      for (var c = 0; c < 4; c++) hex += ((state[t] >>> (c * 8)) & 255).toString(16).padStart(2, '0');
    }
    return hex;
  }

  globalThis.lx = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    version: '2.0.0',
    env: 'desktop',
    currentScriptInfo: {},
    on: function(ev, fn) {
      if (typeof fn === 'function') handlers[ev] = fn;
    },
    send: function(ev, data) {
      parent.postMessage({ type: 'lx:event', instanceId: INSTANCE_ID, event: ev, data: data }, '*');
      return Promise.resolve();
    },
    request: function(url, options, callback) {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }
      var reqId = ++httpSeq;
      var cancelled = false;
      pendingHttp.set(reqId, function(err, resp, body) {
        if (!cancelled && typeof callback === 'function') callback(err, resp, body);
      });
      parent.postMessage({
        type: 'lx:http',
        instanceId: INSTANCE_ID,
        reqId: reqId,
        url: String(url || ''),
        options: options || {}
      }, '*');
      return function cancel() { cancelled = true; pendingHttp.delete(reqId); };
    },
    utils: {
      buffer: { from: toBytes, bufToString: bufToString },
      crypto: {
        randomBytes: function(n) { return crypto.getRandomValues(new Uint8Array(Math.max(0, Number(n) || 0))); },
        md5: md5
      },
      zlib: {
        inflate: function() { return Promise.reject(new Error('zlib.inflate unsupported')); },
        deflate: function() { return Promise.reject(new Error('zlib.deflate unsupported')); }
      }
    }
  };
  window.lx = globalThis.lx;

  window.addEventListener('message', async function(e) {
    var d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'lx:boot') {
      INSTANCE_ID = d.instanceId;
      globalThis.lx.currentScriptInfo = d.info || {};
      try {
        var fn = new Function(String(d.code || ''));
        fn();
        parent.postMessage({ type: 'lx:booted', instanceId: INSTANCE_ID, ok: true }, '*');
      } catch (err) {
        parent.postMessage({
          type: 'lx:booted',
          instanceId: INSTANCE_ID,
          ok: false,
          error: err && err.message ? err.message : String(err)
        }, '*');
      }
      return;
    }
    if (d.instanceId !== INSTANCE_ID) return;
    if (d.type === 'lx:http:res') {
      var cb = pendingHttp.get(d.reqId);
      pendingHttp.delete(d.reqId);
      if (cb) cb(d.err ? new Error(d.err) : null, d.resp || null, d.body);
      return;
    }
    if (d.type === 'lx:resolve') {
      try {
        if (typeof handlers.request !== 'function') {
          throw new Error('该脚本未注册 lx.on("request") 解析器');
        }
        var res = await handlers.request({ source: d.source, action: d.action, info: d.info });
        var url = typeof res === 'string' ? res : (res && typeof res.url === 'string' ? res.url : '');
        parent.postMessage({ type: 'lx:resolve:res', instanceId: INSTANCE_ID, callId: d.callId, ok: Boolean(url), url: url }, '*');
      } catch (err) {
        parent.postMessage({
          type: 'lx:resolve:res',
          instanceId: INSTANCE_ID,
          callId: d.callId,
          ok: false,
          error: err && err.message ? err.message : String(err)
        }, '*');
      }
    }
  });
  parent.postMessage({ type: 'lx:ready' }, '*');
})();
</script></body></html>`;

interface ActiveSandbox {
  scriptKey: string;
  instanceId: string;
  iframe: HTMLIFrameElement;
  supportedSources: string[];
  readyPromise: Promise<string[]>;
  pendingCalls: Map<number, { resolve: (url: string) => void; reject: (err: Error) => void }>;
  dispose: () => void;
}

let activeSandbox: ActiveSandbox | null = null;
let callSeq = 0;

function qualityToLx(quality: MusicQuality): string {
  if (quality === '999') return 'flac';
  if (quality === '320') return '320k';
  return '128k';
}

function createSandbox(script: LxSourceScript): ActiveSandbox {
  if (activeSandbox) {
    activeSandbox.dispose();
    activeSandbox = null;
  }

  const instanceId = `lx_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const iframe = document.createElement('iframe');
  // 严格沙箱隔离：不授予 allow-same-origin，脚本完全无法读取主站 Cookie / LocalStorage / DOM
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.style.display = 'none';
  iframe.setAttribute('aria-hidden', 'true');

  const pendingCalls = new Map<number, { resolve: (url: string) => void; reject: (err: Error) => void }>();
  const supportedSources = [...(script.supportedSources ?? [])];

  let resolveBoot!: (sources: string[]) => void;
  let rejectBoot!: (err: Error) => void;
  const readyPromise = new Promise<string[]>((res, rej) => {
    resolveBoot = res;
    rejectBoot = rej;
  });

  let bootSettled = false;
  let initedTimer: number | null = null;
  const overallTimer = window.setTimeout(() => {
    if (!bootSettled) {
      bootSettled = true;
      rejectBoot(new Error('洛雪音源脚本初始化超时'));
    }
  }, 5500);

  const onMessage = async (evt: MessageEvent) => {
    if (evt.source !== iframe.contentWindow) return;
    const d = evt.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return;

    if (d.type === 'lx:ready') {
      iframe.contentWindow?.postMessage(
        {
          type: 'lx:boot',
          instanceId,
          code: script.code,
          info: {
            name: script.name,
            version: script.version || '1.0.0',
            author: script.author || '',
            description: script.description || '',
            homepage: script.homepage || '',
            rawScript: script.code,
          },
        },
        '*'
      );
      return;
    }

    if (d.instanceId !== instanceId) return;

    if (d.type === 'lx:booted') {
      if (!d.ok) {
        if (!bootSettled) {
          bootSettled = true;
          window.clearTimeout(overallTimer);
          rejectBoot(new Error(String(d.error || '脚本执行出错')));
        }
        return;
      }
      // 等待 lx.send('inited', ...) 或 450ms 后直接认为就绪
      initedTimer = window.setTimeout(() => {
        if (!bootSettled) {
          bootSettled = true;
          window.clearTimeout(overallTimer);
          resolveBoot(supportedSources);
        }
      }, 450);
      return;
    }

    if (d.type === 'lx:event' && d.event === 'inited') {
      const payload = (d.data || {}) as { sources?: Record<string, unknown> };
      const keys = payload?.sources && typeof payload.sources === 'object' ? Object.keys(payload.sources) : [];
      if (keys.length > 0) {
        supportedSources.splice(0, supportedSources.length, ...keys);
      }
      if (!bootSettled) {
        bootSettled = true;
        if (initedTimer !== null) window.clearTimeout(initedTimer);
        window.clearTimeout(overallTimer);
        resolveBoot(supportedSources);
      }
      return;
    }

    if (d.type === 'lx:http') {
      const reqId = Number(d.reqId);
      const url = String(d.url || '');
      const options = (d.options || {}) as Record<string, unknown>;
      try {
        const res = await fetch('/api/music/lx-proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, options }),
          signal: AbortSignal.timeout(10_000),
        });
        const data = (await res.json()) as {
          statusCode?: number;
          statusMessage?: string;
          headers?: Record<string, string>;
          body?: unknown;
          error?: string;
        };
        if (!res.ok) {
          iframe.contentWindow?.postMessage(
            { type: 'lx:http:res', instanceId, reqId, err: data.error || `HTTP ${res.status}` },
            '*'
          );
          return;
        }
        iframe.contentWindow?.postMessage(
          {
            type: 'lx:http:res',
            instanceId,
            reqId,
            err: null,
            resp: {
              statusCode: data.statusCode ?? 200,
              statusMessage: data.statusMessage ?? 'OK',
              headers: data.headers ?? {},
              body: data.body,
            },
            body: data.body,
          },
          '*'
        );
      } catch (err) {
        iframe.contentWindow?.postMessage(
          {
            type: 'lx:http:res',
            instanceId,
            reqId,
            err: err instanceof Error ? err.message : 'Network error',
          },
          '*'
        );
      }
      return;
    }

    if (d.type === 'lx:resolve:res') {
      const callId = Number(d.callId);
      const pending = pendingCalls.get(callId);
      pendingCalls.delete(callId);
      if (!pending) return;
      if (d.ok && typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) {
        pending.resolve(d.url.trim());
      } else {
        pending.reject(new Error(String(d.error || '脚本未返回有效音频地址')));
      }
    }
  };

  window.addEventListener('message', onMessage);
  iframe.srcdoc = SANDBOX_HTML;
  document.body.appendChild(iframe);

  const sandbox: ActiveSandbox = {
    scriptKey: `${script.id}:${script.updatedAt}`,
    instanceId,
    iframe,
    supportedSources,
    readyPromise,
    pendingCalls,
    dispose: () => {
      if (initedTimer !== null) window.clearTimeout(initedTimer);
      window.clearTimeout(overallTimer);
      window.removeEventListener('message', onMessage);
      for (const [, p] of pendingCalls) p.reject(new Error('脚本已重置'));
      pendingCalls.clear();
      iframe.remove();
    },
  };

  activeSandbox = sandbox;
  return sandbox;
}

async function ensureSandbox(script: LxSourceScript): Promise<ActiveSandbox> {
  const key = `${script.id}:${script.updatedAt}`;
  if (activeSandbox && activeSandbox.scriptKey === key) {
    await activeSandbox.readyPromise;
    return activeSandbox;
  }
  const sb = createSandbox(script);
  await sb.readyPromise;
  return sb;
}

/** 初始化洛雪脚本并返回其声明支持的平台代号列表 (wy / tx / kg / kw / mg) */
export async function inspectLxScript(script: LxSourceScript): Promise<string[]> {
  const sb = await ensureSandbox(script);
  return sb.supportedSources;
}

/** 调用当前启用的洛雪脚本解析单曲直链；不支持或解析失败返回 null */
export async function resolveTrackWithLxScript(
  script: LxSourceScript,
  track: MusicTrack,
  quality: MusicQuality,
  timeoutMs = 8000
): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  const lxSource = mapPlatformToLxSource(track.source);
  if (!lxSource) return null;

  try {
    const sb = await ensureSandbox(script);
    if (sb.supportedSources.length > 0 && !sb.supportedSources.includes(lxSource)) {
      return null;
    }
    const callId = ++callSeq;
    const url = await new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        sb.pendingCalls.delete(callId);
        reject(new Error('洛雪音源解析超时'));
      }, timeoutMs);
      sb.pendingCalls.set(callId, {
        resolve: (u) => {
          window.clearTimeout(timer);
          resolve(u);
        },
        reject: (e) => {
          window.clearTimeout(timer);
          reject(e);
        },
      });
      sb.iframe.contentWindow?.postMessage(
        {
          type: 'lx:resolve',
          instanceId: sb.instanceId,
          callId,
          source: lxSource,
          action: 'musicUrl',
          info: {
            type: qualityToLx(quality),
            musicInfo: {
              songmid: track.id,
              hash: track.id,
              copyrightId: track.id,
              name: track.name,
              singer: track.artist,
              albumName: track.album || '',
              meta: { songId: track.id },
            },
          },
        },
        '*'
      );
    });
    return url;
  } catch {
    return null;
  }
}

/** 导入/保存前快速测试洛雪脚本：验证初始化握手 + 试解析一首示例曲目 */
export async function testLxScript(script: LxSourceScript): Promise<LxTestResult> {
  const started = performance.now();
  try {
    // 强制重建以测试最新代码
    if (activeSandbox) {
      activeSandbox.dispose();
      activeSandbox = null;
    }
    const sb = createSandbox(script);
    const sources = await sb.readyPromise;
    const firstSource = sources[0] || 'wy';
    const samplePlatform =
      firstSource === 'tx'
        ? 'tencent'
        : firstSource === 'kg'
          ? 'kugou'
          : firstSource === 'kw'
            ? 'kuwo'
            : 'netease';
    const sampleId = samplePlatform === 'tencent' ? '003aAYrm3GE0Ac' : '185811';
    const url = await resolveTrackWithLxScript(
      script,
      {
        id: sampleId,
        name: '稻香',
        artist: '周杰伦',
        album: '魔杰座',
        source: samplePlatform,
      },
      '320',
      7500
    );
    return {
      ok: true,
      supportedSources: sources,
      resolvedUrl: url || undefined,
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (err) {
    return {
      ok: false,
      supportedSources: [],
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : '测试失败',
    };
  }
}
