import type { ChildProcessWithoutNullStreams } from 'node:child_process';

/**
 * 把子进程的标准输出转成响应流：
 * - 客户端读得慢时暂停读取管道，由系统管道反压 ffmpeg，内存不会无限增长；
 * - 错误输出必须持续读走，否则管道写满后进程会永久卡住。
 */
export function streamProcessOutput(
  proc: ChildProcessWithoutNullStreams,
  highWaterMark = 2 * 1024 * 1024
): ReadableStream<Uint8Array> {
  proc.stderr.resume();
  proc.stdin.on('error', () => {});
  let closed = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const close = () => {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch { /* 已取消 */ }
        };
        proc.stdout.on('data', (chunk: Buffer) => {
          if (closed) return;
          try {
            controller.enqueue(new Uint8Array(chunk));
            if ((controller.desiredSize ?? 0) <= 0) proc.stdout.pause();
          } catch {
            closed = true;
            try { proc.kill('SIGKILL'); } catch { /* 进程可能已退出 */ }
          }
        });
        // 不监听进程 exit：它可能早于管道数据读完，会截断结尾
        proc.stdout.on('end', close);
        proc.stdout.on('close', close);
        proc.stdout.on('error', close);
        proc.on('error', close);
      },
      pull() {
        proc.stdout.resume();
      },
      cancel() {
        closed = true;
        try { proc.kill('SIGKILL'); } catch { /* 进程可能已退出 */ }
        proc.stdout.resume();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark })
  );
}
