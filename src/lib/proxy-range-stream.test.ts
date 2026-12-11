import { describe, expect, it } from 'vitest';
import {
  buildRangeChunkTasks,
  createMultiRangeReadableStream,
  parseClientRangeHeader,
  parseContentRangeHeader,
  planInitialRangeProbe,
} from './proxy-range-stream';

function bytesFrom(text: string): ReadableStream<Uint8Array> {
  const buf = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(buf);
      ctrl.close();
    },
  });
}

async function readAllBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      parts.push(value);
      total += value.byteLength;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    merged.set(p, offset);
    offset += p.byteLength;
  }
  return merged;
}

describe('proxy-range-stream', () => {
  it('parses open-ended vs bounded Range headers accurately', () => {
    expect(parseClientRangeHeader(null)).toEqual({ kind: 'none' });
    expect(parseClientRangeHeader('bytes=0-')).toEqual({ kind: 'open', start: 0 });
    expect(parseClientRangeHeader('bytes=1048576-')).toEqual({ kind: 'open', start: 1048576 });
    expect(parseClientRangeHeader('bytes=0-1023')).toEqual({ kind: 'bounded' });
    expect(parseClientRangeHeader('bytes=-500')).toEqual({ kind: 'bounded' });
  });

  it('parses Content-Range headers and rejects malformed or unknown totals', () => {
    expect(parseContentRangeHeader('bytes 0-524287/2097152')).toEqual({
      start: 0,
      end: 524287,
      total: 2097152,
    });
    expect(parseContentRangeHeader('bytes 0-524287/*')).toBeNull();
    expect(parseContentRangeHeader('bytes 100-50/1000')).toBeNull();
  });

  it('only probes open ranges or explicit media files (never m3u8)', () => {
    const mp4NoRange = new Request('http://localhost/api/proxy?url=https://cdn.example/a.mp4?token=1');
    expect(planInitialRangeProbe(mp4NoRange, 'https://cdn.example/a.mp4?token=1', { isM3u8Url: false })).toMatchObject({
      enabled: true,
      injected: true,
      start: 0,
    });

    const m3u8WithRange = new Request('http://localhost/api/proxy?url=https://cdn.example/index.m3u8', {
      headers: { Range: 'bytes=0-' },
    });
    expect(planInitialRangeProbe(m3u8WithRange, 'https://cdn.example/index.m3u8', { isM3u8Url: true })).toEqual({
      enabled: false,
      injected: false,
      start: 0,
      probeRange: null,
    });

    const unknownWithOpenRange = new Request('http://localhost/api/proxy?url=https://cdn.example/blob', {
      headers: { Range: 'bytes=4096-' },
    });
    expect(planInitialRangeProbe(unknownWithOpenRange, 'https://cdn.example/blob', { isM3u8Url: false })).toMatchObject({
      enabled: true,
      injected: false,
      start: 4096,
    });
  });

  it('splits remaining byte range into ordered chunk tasks', () => {
    expect(buildRangeChunkTasks(10, 25, 6)).toEqual([
      { idx: 0, start: 10, end: 15 },
      { idx: 1, start: 16, end: 21 },
      { idx: 2, start: 22, end: 24 },
    ]);
  });

  it('stitches initial stream with concurrent out-of-order Range workers in exact byte order', async () => {
    const payload = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    const total = payload.length;
    const initialEnd = 9;
    let inFlight = 0;
    let maxInFlight = 0;

    const stream = createMultiRangeReadableStream({
      initialBody: bytesFrom(payload.slice(0, initialEnd + 1)),
      initialEnd,
      total,
      chunkSize: 8,
      concurrency: 4,
      lookaheadChunks: 6,
      fetchChunk: async (start, end) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // 故意打乱响应耗时验证保序重组与真并发
        await new Promise((r) => setTimeout(r, ((start / 8) % 2 === 0) ? 25 : 4));
        inFlight -= 1;
        const slice = payload.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/${total}` },
        });
      },
    });

    const out = new TextDecoder().decode(await readAllBytes(stream));
    expect(out).toBe(payload);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });

  it('retries a transiently failing chunk and still finishes cleanly', async () => {
    const payload = 'AAAABBBBCCCCDDDD';
    const seen = new Map<number, number>();

    const stream = createMultiRangeReadableStream({
      initialBody: bytesFrom(payload.slice(0, 4)),
      initialEnd: 3,
      total: payload.length,
      chunkSize: 4,
      concurrency: 2,
      fetchChunk: async (start, end) => {
        const hits = (seen.get(start) ?? 0) + 1;
        seen.set(start, hits);
        if (start === 8 && hits === 1) {
          return new Response('err', { status: 503 });
        }
        return new Response(payload.slice(start, end + 1), {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/${payload.length}` },
        });
      },
    });

    const out = new TextDecoder().decode(await readAllBytes(stream));
    expect(out).toBe(payload);
    expect(seen.get(8)).toBe(2);
  });
});
