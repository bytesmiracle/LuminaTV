/**
 * /api/proxy 多线程 HTTP Range 分块预拉取流式引擎。
 *
 * 设计目标：
 * - 当上游返回可分片媒体（如 mp4/m4v/mov/webm/mkv 等单文件音视频）且支持
 *   `Accept-Ranges: bytes` 时，把原本浏览器单连接顺序下载转换为最多 4 并发 Range
 *   滑动窗口预拉取（每块 1 MB，首块 512 KB 保首帧 TTFB），成倍拉高单线限速 CDN 吞吐；
 * - 严格基于 ReadableStream `pull()` 背压控制向前预拉最多 LOOKAHEAD_CHUNKS（6 块 ≈ 6 MB），
 *   暂停播放不爆内存，用户 seek / 关闭即通过 AbortController 秒停全部在途分片请求；
 * - 对不支持 Range（返回 200）、总长过小（≤ 首块+512KB）、分段校验异常或非音视频类型自动回退。
 */

export const INITIAL_RANGE_CHUNK_BYTES = 512 * 1024;
export const RANGE_CHUNK_SIZE = 1024 * 1024;
export const MIN_MULTI_RANGE_REMAINING_BYTES = 512 * 1024;
export const RANGE_CONCURRENCY = 4;
export const RANGE_LOOKAHEAD_CHUNKS = 6;
const CHUNK_MAX_ATTEMPTS = 3;

export type ParsedClientRange =
  | { kind: 'none' }
  | { kind: 'open'; start: number }
  | { kind: 'bounded' };

export interface ParsedContentRange {
  start: number;
  end: number;
  total: number;
}

export interface RangeChunkTask {
  idx: number;
  start: number;
  end: number;
}

export type RangeChunkFetcher = (
  start: number,
  end: number,
  signal: AbortSignal
) => Promise<Response>;

const DIRECT_MEDIA_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|mp3|flac|aac|m4a)(?:$)/i;

/** 剥离 query/hash 后判断是否直链单文件音视频 */
export function isDirectRangeMediaUrl(url: string): boolean {
  const bare = url.split(/[?#]/, 1)[0];
  return DIRECT_MEDIA_EXT_RE.test(bare);
}

/** 解析客户端 Request Range 头：仅无结束偏移的 `bytes=N-` 可切分为多段并发拉取 */
export function parseClientRangeHeader(header: string | null): ParsedClientRange {
  if (!header) return { kind: 'none' };
  const trimmed = header.trim();
  if (!trimmed) return { kind: 'none' };
  const m = /^bytes=(\d+)-(\d*)$/i.exec(trimmed);
  if (!m) return { kind: 'bounded' };
  if (m[2] !== '') return { kind: 'bounded' };
  const start = Number(m[1]);
  if (!Number.isSafeInteger(start) || start < 0) return { kind: 'bounded' };
  return { kind: 'open', start };
}

/** 解析上游 `Content-Range: bytes start-end/total`（`total=*` 视为不可切片） */
export function parseContentRangeHeader(header: string | null): ParsedContentRange | null {
  if (!header) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(header.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = Number(m[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= end
  ) {
    return null;
  }
  return { start, end, total };
}

/**
 * 决定首跳请求是否附带试探分块 Range。
 * 仅对 `GET` 且排除明确清单/图片（避免严格校验 Range 的文本源截断成 206 碎片）。
 */
export function planInitialRangeProbe(
  req: Request,
  targetUrl: string,
  options: { isM3u8Url: boolean; forceAccel?: boolean }
): { enabled: boolean; injected: boolean; start: number; probeRange: string | null } {
  if (req.method.toUpperCase() !== 'GET' || options.isM3u8Url) {
    return { enabled: false, injected: false, start: 0, probeRange: null };
  }
  const clientRange = parseClientRangeHeader(req.headers.get('range'));
  if (clientRange.kind === 'bounded') {
    return { enabled: false, injected: false, start: 0, probeRange: null };
  }
  if (clientRange.kind === 'open') {
    const start = clientRange.start;
    return {
      enabled: true,
      injected: false,
      start,
      probeRange: `bytes=${start}-${start + INITIAL_RANGE_CHUNK_BYTES - 1}`,
    };
  }
  if (options.forceAccel || isDirectRangeMediaUrl(targetUrl)) {
    return {
      enabled: true,
      injected: true,
      start: 0,
      probeRange: `bytes=0-${INITIAL_RANGE_CHUNK_BYTES - 1}`,
    };
  }
  return { enabled: false, injected: false, start: 0, probeRange: null };
}

/** 生成 `[startByte .. total-1]` 的定长切片任务清单 */
export function buildRangeChunkTasks(
  startByte: number,
  total: number,
  chunkSize = RANGE_CHUNK_SIZE
): RangeChunkTask[] {
  const tasks: RangeChunkTask[] = [];
  let cursor = startByte;
  let idx = 0;
  while (cursor < total) {
    const end = Math.min(total - 1, cursor + chunkSize - 1);
    tasks.push({ idx, start: cursor, end });
    cursor = end + 1;
    idx += 1;
  }
  return tasks;
}

/** 读取分块响应体并在超出 expectedLen 时立即取消剩余流 */
async function readExactRangeChunk(
  res: Response,
  expectedStart: number,
  expectedLen: number
): Promise<Uint8Array> {
  if (res.status !== 206) {
    try { await res.body?.cancel(); } catch { /* 忽略 */ }
    throw new Error(`分块期望 206，实际收到 ${res.status}`);
  }
  const cr = parseContentRangeHeader(res.headers.get('content-range'));
  if (cr && cr.start !== expectedStart) {
    try { await res.body?.cancel(); } catch { /* 忽略 */ }
    throw new Error(`分块偏移不匹配: 期望 ${expectedStart}，实际 ${cr.start}`);
  }
  if (!res.body) {
    throw new Error('分块响应体为空');
  }
  const reader = res.body.getReader();
  const out = new Uint8Array(expectedLen);
  let filled = 0;
  try {
    while (filled < expectedLen) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const take = Math.min(value.byteLength, expectedLen - filled);
      out.set(take === value.byteLength ? value : value.subarray(0, take), filled);
      filled += take;
      if (filled >= expectedLen) break;
    }
  } finally {
    try { await reader.cancel(); } catch { /* 忽略 */ }
  }
  if (filled < expectedLen) {
    throw new Error(`分块提前截断: 期望 ${expectedLen} 字节，实际 ${filled} 字节`);
  }
  return out;
}

/**
 * 组合首块直出流与后续多并发 Range worker，按精确字节顺序输出 ReadableStream。
 */
export function createMultiRangeReadableStream(params: {
  initialBody: ReadableStream<Uint8Array>;
  initialEnd: number;
  total: number;
  fetchChunk: RangeChunkFetcher;
  upstreamSignal?: AbortSignal;
  chunkSize?: number;
  concurrency?: number;
  lookaheadChunks?: number;
}): ReadableStream<Uint8Array> {
  const {
    initialBody,
    initialEnd,
    total,
    fetchChunk,
    upstreamSignal,
    chunkSize = RANGE_CHUNK_SIZE,
    concurrency = RANGE_CONCURRENCY,
    lookaheadChunks = RANGE_LOOKAHEAD_CHUNKS,
  } = params;

  const tasks = buildRangeChunkTasks(initialEnd + 1, total, chunkSize);
  const abortCtrl = new AbortController();
  const completed = new Map<number, Uint8Array>();

  let nextScheduleIdx = 0;
  let nextEnqueueIdx = 0;
  let initialDone = false;
  let initialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let streamError: unknown = null;
  let waiters: Array<() => void> = [];
  let workerWaiters: Array<() => void> = [];
  let workersStarted = false;

  const notifyAll = () => {
    const rw = waiters;
    waiters = [];
    for (const w of rw) w();
    const ww = workerWaiters;
    workerWaiters = [];
    for (const w of ww) w();
  };

  const cleanup = () => {
    if (!abortCtrl.signal.aborted) abortCtrl.abort();
    completed.clear();
    if (initialReader) {
      void initialReader.cancel().catch(() => {});
      initialReader = null;
    }
    notifyAll();
  };

  const onUpstreamAbort = () => {
    streamError = new Error('客户端取消请求');
    cleanup();
  };
  if (upstreamSignal) {
    if (upstreamSignal.aborted) {
      cleanup();
    } else {
      upstreamSignal.addEventListener('abort', onUpstreamAbort, { once: true });
    }
  }

  const waitForWorkerSlot = (): Promise<void> =>
    new Promise((resolve) => {
      workerWaiters.push(resolve);
    });

  const waitForNextChunk = (): Promise<void> =>
    new Promise((resolve) => {
      waiters.push(resolve);
    });

  const fetchTaskWithRetry = async (task: RangeChunkTask): Promise<Uint8Array> => {
    const expectedLen = task.end - task.start + 1;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < CHUNK_MAX_ATTEMPTS; attempt++) {
      if (abortCtrl.signal.aborted) throw new Error('请求已中止');
      try {
        const res = await fetchChunk(task.start, task.end, abortCtrl.signal);
        return await readExactRangeChunk(res, task.start, expectedLen);
      } catch (err) {
        lastErr = err;
        if (abortCtrl.signal.aborted) throw err;
        if (attempt < CHUNK_MAX_ATTEMPTS - 1) {
          await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('并发分块加载失败');
  };

  const runWorkers = () => {
    if (workersStarted || tasks.length === 0) return;
    workersStarted = true;
    const workerCount = Math.min(Math.max(1, concurrency), tasks.length);
    for (let w = 0; w < workerCount; w++) {
      void (async () => {
        while (!abortCtrl.signal.aborted && !streamError) {
          if (nextScheduleIdx >= tasks.length) return;
          // 背压窗控制：仅允许超前消费锚点 lookaheadChunks 个分片
          if (nextScheduleIdx >= nextEnqueueIdx + Math.max(1, lookaheadChunks)) {
            await waitForWorkerSlot();
            continue;
          }
          const task = tasks[nextScheduleIdx++];
          try {
            const buf = await fetchTaskWithRetry(task);
            if (abortCtrl.signal.aborted || streamError) return;
            completed.set(task.idx, buf);
            notifyAll();
          } catch (err) {
            if (!abortCtrl.signal.aborted && !streamError) {
              streamError = err;
              cleanup();
            }
            return;
          }
        }
      })();
    }
  };

  return new ReadableStream<Uint8Array>({
    start() {
      initialReader = initialBody.getReader();
      runWorkers();
    },
    async pull(controller) {
      // 阶段 1：先消费完已打开的首块响应流，与后台 worker 重叠执行零额外等待
      if (!initialDone && initialReader) {
        try {
          while (!abortCtrl.signal.aborted) {
            const { done, value } = await initialReader.read();
            if (done) {
              initialDone = true;
              initialReader = null;
              break;
            }
            if (value && value.byteLength > 0) {
              controller.enqueue(value);
              return;
            }
          }
        } catch (err) {
          cleanup();
          controller.error(err);
          return;
        }
      }

      // 阶段 2：按 idx 严格递增输出并发预拉好的分块
      while (nextEnqueueIdx < tasks.length) {
        if (streamError) {
          cleanup();
          controller.error(streamError);
          return;
        }
        if (abortCtrl.signal.aborted) {
          controller.close();
          return;
        }
        const chunk = completed.get(nextEnqueueIdx);
        if (chunk) {
          completed.delete(nextEnqueueIdx);
          nextEnqueueIdx += 1;
          notifyAll();
          controller.enqueue(chunk);
          return;
        }
        await waitForNextChunk();
      }

      upstreamSignal?.removeEventListener('abort', onUpstreamAbort);
      controller.close();
    },
    cancel() {
      upstreamSignal?.removeEventListener('abort', onUpstreamAbort);
      cleanup();
    },
  });
}
