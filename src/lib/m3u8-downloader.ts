import { parseM3u8Playlist, type ParsedPlaylist } from './m3u8-parse';
import { StreamingTransmuxer } from './mp4-transmuxer';

/**
 * 整集离线下载：
 * - 分片并发下载（默认 8），单分片 3 次重试，已下载分片写入 Cache Storage
 *   （`libretv-dl-v1` 桶）实现网络层断点——中断后续传不再耗流量；
 * - AES-128 解密用 WebCrypto AES-CBC（HLS 标准），不引入 CryptoJS；
 * - 输出：TS 直接顺序拼接；MP4 经 mux.js 流式转封装（边下边写，不聚整集）；
 * - 保存目标（FS Access / 内存）由调用方在用户手势内选好传入，本模块只管写。
 *
 * 文件层断点的现实约束：FS Access 句柄与内存 Blob 都活不过页面刷新，
 * 因此「断点续传」指网络层——刷新后重试同一任务会跳过已下载的分片，
 * 但需要用户重新选择保存位置。
 */

const DL_CACHE_NAME = 'libretv-dl-v1';
const SEGMENT_TIMEOUT_MS = 20_000;
const MAX_SEGMENT_RETRIES = 3;

export class PauseResumeController {
  private paused = false;
  private waiters: Array<() => void> = [];

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    const waiters = this.waiters.splice(0);
    for (const w of waiters) w();
  }

  getPaused(): boolean {
    return this.paused;
  }

  async waitIfPaused(signal?: AbortSignal): Promise<void> {
    if (!this.paused || signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        signal?.removeEventListener('abort', done);
        const idx = this.waiters.indexOf(done);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve();
      };
      this.waiters.push(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  destroy(): void {
    this.resume();
  }
}

export interface DownloadProgress {
  current: number;
  total: number;
  percentage: number;
  status: 'downloading' | 'processing' | 'done' | 'error';
  message?: string;
}

/**
 * 分片缓存 key。Cache Storage 的 put/match 只接受 http(s) scheme——
 * 自定义字符串（如 `libretv-dl-v1:dl:...`）会被 URL 解析成同名自定义协议，
 * put 直接抛 "Request scheme ... is unsupported"。因此用一段不会被真实
 * 请求的保留域名构造合法 URL，仅作缓存 key 使用；taskId 经编码避免歧义。
 */
const DL_CHUNK_ORIGIN = 'https://dl.libretv.local';

function dlChunkKey(taskId: string, index: number): string {
  return `${DL_CHUNK_ORIGIN}/${encodeURIComponent(taskId)}/${index}`;
}

/** 非 HTTPS 安全上下文（如局域网 HTTP）无 Cache Storage 时的内存降级桶 */
const memoryFallbackChunks = new Map<string, ArrayBuffer>();

interface ChunkStore {
  has(key: string): Promise<boolean>;
  get(key: string): Promise<ArrayBuffer | undefined>;
  put(key: string, buf: ArrayBuffer): Promise<void>;
}

async function openChunkStore(): Promise<ChunkStore> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(DL_CACHE_NAME);
      return {
        async has(key) {
          return Boolean(await cache.match(new Request(key)));
        },
        async get(key) {
          const resp = await cache.match(new Request(key));
          return resp ? resp.arrayBuffer() : undefined;
        },
        async put(key, buf) {
          await cache.put(
            new Request(key),
            new Response(buf.slice(0), { headers: { 'Content-Type': 'video/mp2t' } })
          );
        },
      };
    } catch { /* 安全上下文受限时降级内存桶 */ }
  }
  return {
    async has(key) {
      return memoryFallbackChunks.has(key);
    },
    async get(key) {
      return memoryFallbackChunks.get(key)?.slice(0);
    },
    async put(key, buf) {
      memoryFallbackChunks.set(key, buf.slice(0));
    },
  };
}

export async function clearDownloadChunks(taskId: string): Promise<void> {
  const prefix = `${DL_CHUNK_ORIGIN}/${encodeURIComponent(taskId)}/`;
  for (const k of Array.from(memoryFallbackChunks.keys())) {
    if (k.startsWith(prefix)) memoryFallbackChunks.delete(k);
  }
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(DL_CACHE_NAME);
    const keys = await cache.keys();
    await Promise.all(keys.filter((r) => r.url.startsWith(prefix)).map((r) => cache.delete(r)));
  } catch { /* 忽略 */ }
}

async function fetchSegment(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const res = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(SEGMENT_TIMEOUT_MS), signal]), headers: { Accept: '*/*' } });
  if (!res.ok) throw new Error(`分片 HTTP ${res.status}`);
  return res.arrayBuffer();
}

/**
 * HLS AES-128 分片解密（AES-CBC / PKCS7）。
 * IV 规则（RFC 8216 §4.3.2.4）：KEY 带IV 属性时全部分片共用；**无 IV 属性时
 * IV = 分片的媒体序列号（16 字节大端）**，逐分片递增——恒用零向量会导致
 * 首片恰好正确、后续全部解密失败。
 */
function ivForSegment(mediaSequence: number, segmentIndexZeroBased: number): Uint8Array {
  const seq = BigInt(mediaSequence + segmentIndexZeroBased);
  const iv = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    iv[15 - i] = Number((seq >> BigInt(8 * i)) & 0xffn);
  }
  return iv;
}

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.padStart(32, '0').slice(0, 32).match(/.{2}/g)!.map((h) => parseInt(h, 16)));
}

export async function decryptSegment(
  data: ArrayBuffer,
  key: BufferSource,
  ivHex: string | undefined,
  mediaSequence: number,
  segmentIndexZeroBased: number
): Promise<ArrayBuffer> {
  const iv = ivHex ? hexToBytes(ivHex) : ivForSegment(mediaSequence, segmentIndexZeroBased);
  const cryptoKey = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, cryptoKey, data);
}

export interface DownloadJobOptions {
  taskId: string;
  url: string;
  title: string;
  format: 'TS' | 'MP4';
  concurrency?: number;
  signal: AbortSignal;
  pause: PauseResumeController;
  onProgress: (p: DownloadProgress) => void;
  /** 在用户手势内选好的保存目标 */
  target: import('./download-saver').SaveTarget;
}

/**
 * 执行一次整集下载。调用方（DownloadManager）负责：
 * 在用户手势内 pickSaveTarget、构造 AbortSignal/PauseResumeController、
 * 更新 Dexie 任务状态；本函数只负责解析 → 并发下载 → 顺序写出。
 */
export async function runDownloadJob(opts: DownloadJobOptions): Promise<void> {
  const { taskId, url, format, signal, pause, onProgress, target } = opts;
  const concurrency = Math.min(Math.max(opts.concurrency ?? 8, 1), 16);

  const report = (current: number, total: number, status: DownloadProgress['status'], message?: string) => {
    onProgress({
      current,
      total,
      percentage: total > 0 ? Math.round((current / total) * 100) : 0,
      status,
      message,
    });
  };

  // —— 解析（重试 2 次） ——
  let parsed: ParsedPlaylist;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      parsed = await parseM3u8Playlist(url, 0, undefined, { stripLeadAd: true });
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr || !parsed!) {
    throw new Error(`播放列表解析失败：${lastErr instanceof Error ? lastErr.message : '未知错误'}`);
  }
  if (parsed.byterange) throw new Error('该集使用 BYTERANGE 分片，暂不支持下载');

  const total = parsed.segments.length;
  report(0, total, 'downloading');

  // —— AES key 预取 ——
  let aesKey: ArrayBuffer | undefined;
  if (parsed.aesConf) {
    const res = await fetch(parsed.aesConf.uri, { signal });
    if (!res.ok) throw new Error(`解密密钥加载失败：HTTP ${res.status}`);
    aesKey = await res.arrayBuffer();
  }

  // —— 并发下载分片（Cache Storage 断点，非 HTTPS 自动降级内存桶） ——
  const store = await openChunkStore();
  const chunkKey = (index: number) => dlChunkKey(taskId, index);
  let cursor = 0;
  // 恢复：统计已有分片数作为起点
  let current = 0;
  for (let i = 1; i <= total; i++) {
    if (await store.has(chunkKey(i))) current += 1;
  }
  report(current, total, 'downloading');

  const worker = async (): Promise<void> => {
    while (cursor < total) {
      if (signal.aborted) return;
      await pause.waitIfPaused(signal);
      if (signal.aborted) return;
      const index = ++cursor; // 1 基
      if (index > total) return;
      if (signal.aborted) return;
      await pause.waitIfPaused(signal);
      if (signal.aborted) return;
      if (await store.has(chunkKey(index))) {
        // 已在恢复预统计里计入，不再累加——否则续传时进度重复计数超过 100%
        continue;
      }
      const seg = parsed.segments[index - 1];
      let buffer: ArrayBuffer | undefined;
      for (let retry = 0; retry < MAX_SEGMENT_RETRIES; retry++) {
        if (signal.aborted) return;
        try {
          buffer = await fetchSegment(seg.url, signal);
          break;
        } catch {
          if (signal.aborted) return;
          await new Promise((r) => setTimeout(r, 1000 * (retry + 1)));
        }
      }
      if (!buffer) {
        throw new Error(`分片 ${index} 下载失败（已重试 ${MAX_SEGMENT_RETRIES} 次）`);
      }
      await store.put(chunkKey(index), buffer);
      current += 1;
      report(current, total, 'downloading');
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (signal.aborted) {
    await target.abort();
    return;
  }

  // —— 顺序写出（转封装 / 拼接） ——
  report(total, total, 'processing');
  if (format === 'MP4') {
    // 传入整集时长：mux.js 恒把 moov 时长写成 0xFFFFFFFF（timescale 90000
    // → 播放器显示 13:15:21），必须在写出 initSegment 前回填真实值
    const transmuxer = new StreamingTransmuxer(target, { durationSeconds: parsed.totalDuration });
    for (let i = 1; i <= total; i++) {
      if (signal.aborted) {
        await target.abort();
        return;
      }
      await pause.waitIfPaused(signal);
      if (signal.aborted) {
        await target.abort();
        return;
      }
      let data = await store.get(chunkKey(i));
      if (!data) throw new Error(`分片 ${i} 缓存丢失，请重试`);
      if (aesKey && parsed.aesConf) {
        data = await decryptSegment(data, aesKey, parsed.aesConf.iv, parsed.mediaSequence, i - 1);
      }
      await transmuxer.pushAndTransmux(new Uint8Array(data));
    }
    await transmuxer.finish();
  } else {
    for (let i = 1; i <= total; i++) {
      if (signal.aborted) {
        await target.abort();
        return;
      }
      await pause.waitIfPaused(signal);
      if (signal.aborted) {
        await target.abort();
        return;
      }
      let data = await store.get(chunkKey(i));
      if (!data) throw new Error(`分片 ${i} 缓存丢失，请重试`);
      if (aesKey && parsed.aesConf) {
        data = await decryptSegment(data, aesKey, parsed.aesConf.iv, parsed.mediaSequence, i - 1);
      }
      await target.write(new Uint8Array(data));
    }
    await target.close();
  }
  report(total, total, 'done');
}
