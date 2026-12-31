import type { DownloadTaskEntry } from './db';

/** 进度每秒落库一次；这么久没更新说明推进它的页面已刷新或关闭 */
export const INTERRUPTED_AFTER_MS = 30_000;

/** 把无人推进的「下载中」任务显示为已暂停，否则界面只给「暂停」按钮，任务永远无法继续 */
export function markInterrupted(
  rows: DownloadTaskEntry[],
  isRunningHere: (id: string) => boolean,
  now = Date.now()
): DownloadTaskEntry[] {
  return rows.map((row) =>
    row.status === 'downloading' && !isRunningHere(row.id) && now - row.updatedAt > INTERRUPTED_AFTER_MS
      ? { ...row, status: 'paused' }
      : row
  );
}
