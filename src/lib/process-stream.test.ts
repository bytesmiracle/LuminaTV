import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { streamProcessOutput } from './process-stream';

function fakeProc() {
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  return proc as typeof proc & ChildProcessWithoutNullStreams;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('转码进程输出', () => {
  it('持续读走错误输出，避免管道写满后进程卡死', async () => {
    const proc = fakeProc();
    streamProcessOutput(proc, 1024);
    for (let i = 0; i < 200; i++) proc.stderr.write(Buffer.alloc(1024));
    await settle();
    expect(proc.stderr.readableLength).toBe(0);
  });

  it('客户端读得慢时暂停读取，恢复后数据完整', async () => {
    const proc = fakeProc();
    const stream = streamProcessOutput(proc, 4096);
    for (let i = 0; i < 64; i++) proc.stdout.write(Buffer.alloc(1024, i));
    proc.stdout.end();
    await settle();
    expect(proc.stdout.isPaused()).toBe(true);
    expect(proc.stdout.readableLength + proc.stdout.writableLength).toBeGreaterThan(48 * 1024);
    const out = Buffer.from(await new Response(stream).arrayBuffer());
    expect(out.length).toBe(64 * 1024);
    expect(out[out.length - 1]).toBe(63);
  });

  it('客户端离开时结束进程；进程启动失败时结束响应', async () => {
    const a = fakeProc();
    await streamProcessOutput(a, 1024).cancel();
    expect(a.kill).toHaveBeenCalled();
    const b = fakeProc();
    const body = new Response(streamProcessOutput(b, 1024)).arrayBuffer();
    b.emit('error', new Error('ENOENT'));
    expect((await body).byteLength).toBe(0);
  });
});
