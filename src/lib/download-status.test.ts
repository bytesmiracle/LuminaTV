import { describe, expect, it } from 'vitest';
import type { DownloadTaskEntry } from './db';
import { INTERRUPTED_AFTER_MS, markInterrupted } from './download-status';

const NOW = 1_000_000_000;
const task = (id: string, patch: Partial<DownloadTaskEntry>) =>
  ({ id, status: 'downloading', updatedAt: NOW, ...patch }) as DownloadTaskEntry;

describe('页面刷新后中断的下载', () => {
  it('没有页面在推进的“下载中”任务显示为已暂停，用户才能点继续', () => {
    const stale = NOW - INTERRUPTED_AFTER_MS - 1;
    const rows = markInterrupted(
      [
        task('stale', { updatedAt: stale }),
        task('here', { updatedAt: stale }),
        task('other-tab', { updatedAt: NOW - 1000 }),
        task('done', { status: 'completed', updatedAt: stale }),
      ],
      (id) => id === 'here',
      NOW
    );
    expect(rows.map((r) => r.status)).toEqual(['paused', 'downloading', 'downloading', 'completed']);
  });
});
