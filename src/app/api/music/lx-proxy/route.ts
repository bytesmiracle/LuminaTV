import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { fetchWithSafeRedirects } from '@/lib/fetch-utils';
import { parseLxScriptMeta } from '@/lib/music-providers';
import { checkUpstreamAllowed } from '@/lib/ssrf';

export const runtime = 'nodejs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_SCRIPT_BYTES = 512 * 1024;
const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD']);
const BLOCKED_REQ_HEADERS = new Set(['host', 'connection', 'content-length', 'origin', 'cookie']);

/** GET ?action=fetch-script&url=...：安全拉取远程洛雪 .js 音源脚本 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = new URL(req.url).searchParams;
  const action = (sp.get('action') || '').trim();
  const targetUrl = (sp.get('url') || '').trim();

  if (action !== 'fetch-script' || !/^https?:\/\//i.test(targetUrl)) {
    return NextResponse.json({ error: '无效的脚本地址' }, { status: 400 });
  }

  const verdict = await checkUpstreamAllowed(targetUrl);
  if (!verdict.ok) {
    return NextResponse.json({ error: '该脚本地址不在允许的网络范围内' }, { status: 403 });
  }

  try {
    const { res } = await fetchWithSafeRedirects(targetUrl, {
      headers: { 'User-Agent': UA, Accept: 'text/plain,application/javascript,*/*' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: `脚本下载失败（HTTP ${res.status}）` }, { status: 502 });
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) {
      return NextResponse.json({ error: '该链接返回了网页 HTML 而非 .js 脚本，请使用 Raw 原文件地址' }, { status: 400 });
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_SCRIPT_BYTES) {
      return NextResponse.json({ error: '脚本体积过大（超过 512 KB 上限）' }, { status: 413 });
    }
    const code = new TextDecoder().decode(buf);
    if (!code.trim()) {
      return NextResponse.json({ error: '脚本内容为空' }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      code,
      meta: parseLxScriptMeta(code),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '拉取脚本失败' },
      { status: 502 }
    );
  }
}

/** POST：为隔离沙箱中的洛雪音源脚本提供受 SSRF 校验保护的 HTTP 请求代理 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let payload: {
    url?: string;
    options?: {
      method?: string;
      headers?: Record<string, unknown>;
      body?: unknown;
      form?: Record<string, unknown>;
      formUrlEncoded?: Record<string, unknown>;
      timeout?: number;
    };
  };
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: '无效的 JSON 请求体' }, { status: 400 });
  }

  const targetUrl = String(payload?.url || '').trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    return NextResponse.json({ error: '非法的上游请求地址' }, { status: 400 });
  }

  const verdict = await checkUpstreamAllowed(targetUrl);
  if (!verdict.ok) {
    return NextResponse.json({ error: '目标地址受安全策略限制' }, { status: 403 });
  }

  const opts = payload.options || {};
  const method = String(opts.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return NextResponse.json({ error: `不支持的请求方法: ${method}` }, { status: 405 });
  }

  const headers: Record<string, string> = { 'User-Agent': UA };
  if (opts.headers && typeof opts.headers === 'object') {
    for (const [k, v] of Object.entries(opts.headers)) {
      const lower = k.toLowerCase();
      if (BLOCKED_REQ_HEADERS.has(lower) || v == null) continue;
      headers[k] = String(v);
    }
  }

  let body: string | undefined;
  if (method === 'POST') {
    const formObj = opts.formUrlEncoded || opts.form;
    if (formObj && typeof formObj === 'object') {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(formObj)) {
        if (v != null) sp.set(k, String(v));
      }
      body = sp.toString();
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    } else if (opts.body !== undefined && opts.body !== null) {
      if (typeof opts.body === 'string') {
        body = opts.body;
      } else {
        body = JSON.stringify(opts.body);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }
    }
  }

  const timeoutMs = Math.min(12_000, Math.max(2000, Number(opts.timeout) || 8500));

  try {
    const { res } = await fetchWithSafeRedirects(targetUrl, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_PROXY_BODY_BYTES) {
      return NextResponse.json({ error: '上游响应体积过大' }, { status: 502 });
    }
    const text = new TextDecoder().decode(buf);
    let parsedBody: unknown = text;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('json') || /^\s*[\[{]/.test(text)) {
      try {
        parsedBody = JSON.parse(text);
      } catch {
        parsedBody = text;
      }
    }
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((val, key) => {
      respHeaders[key] = val;
    });

    return NextResponse.json({
      statusCode: res.status,
      statusMessage: res.statusText || 'OK',
      headers: respHeaders,
      body: parsedBody,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '上游请求失败' },
      { status: 502 }
    );
  }
}
