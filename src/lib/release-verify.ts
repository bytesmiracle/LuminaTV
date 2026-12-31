import crypto from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { ProxyAgent } from 'undici';
import { getUpstreamProxyUrl, isNoProxyHost } from './ssrf';

/**
 * 下载文件的完整性校验。安装包与组件可以从第三方镜像下载，
 * 但期望的 SHA-256 只取自 GitHub 官方域名或代码内固定值，镜像无法同时篡改两者。
 */

function fetchWithOptionalProxy(url: string, init: RequestInit): Promise<Response> {
  const proxyUrl = getUpstreamProxyUrl();
  if (!proxyUrl || isNoProxyHost(new URL(url).hostname)) return fetch(url, init);
  const dispatcher = new ProxyAgent(proxyUrl);
  return fetch(url, { ...init, dispatcher } as RequestInit).finally(() => {
    void dispatcher.close().catch(() => {});
  });
}

export function parseSha256Digest(digest: string | null | undefined): string | null {
  return /^sha256:([0-9a-f]{64})$/i.exec(digest?.trim() ?? '')?.[1].toLowerCase() ?? null;
}

export function parseSha256Sums(text: string, fileName: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2] === fileName) return m[1].toLowerCase();
  }
  return null;
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
}

/** 与期望摘要不符时抛错；调用方负责删除文件 */
export async function assertSha256(filePath: string, expected: string): Promise<void> {
  if ((await sha256File(filePath)) !== expected) {
    throw new Error('文件 SHA-256 与官方发布不一致，已丢弃');
  }
}

/**
 * 取最新 Release 中某文件的下载地址与摘要：优先 GitHub API，
 * 失败（如接口限流）时读取官方发布的校验文件；两者都拿不到则抛错。
 */
export async function fetchReleaseAsset(
  repo: string,
  asset: string,
  sumsAsset: string
): Promise<{ url: string; sha256: string }> {
  const headers = { 'User-Agent': 'LuminaTV' };
  const base = `https://github.com/${repo}/releases`;
  try {
    const res = await fetchWithOptionalProxy(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { ...headers, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        tag_name?: string;
        assets?: Array<{ name: string; digest?: string | null }>;
      };
      const sha256 = parseSha256Digest(data.assets?.find((a) => a.name === asset)?.digest);
      if (sha256 && data.tag_name) {
        return { url: `${base}/download/${encodeURIComponent(data.tag_name)}/${asset}`, sha256 };
      }
    }
  } catch { /* 改读校验文件 */ }

  const res = await fetchWithOptionalProxy(`${base}/latest/download/${sumsAsset}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  const sha256 = res?.ok ? parseSha256Sums(await res.text(), asset) : null;
  if (!sha256) throw new Error('无法从 GitHub 获取官方 SHA-256，请检查网络或代理后重试');
  return { url: `${base}/latest/download/${asset}`, sha256 };
}
