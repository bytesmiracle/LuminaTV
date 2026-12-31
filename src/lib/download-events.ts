/**
 * 下载管理器的事件入口。与组件分开存放，让播放页、顶栏等只派发事件的地方
 * 不必把整个下载器（分片下载、转封装）打进首屏。
 */
export const ADD_TASK_EVENT = 'libretv:add-download';
export const ADD_BATCH_EVENT = 'libretv:add-batch-downloads';
export const SHOW_MANAGER_EVENT = 'libretv:show-download-manager';
export const DOWNLOADS_UPDATED_EVENT = 'libretv:downloads-updated';

export interface AddDownloadPayload {
  url: string;
  title: string;
  format?: 'TS' | 'MP4';
}

/** 播放页等处调用：把一集加入下载队列（必须在用户手势内调用） */
export function enqueueDownload(payload: AddDownloadPayload): void {
  window.dispatchEvent(new CustomEvent(ADD_TASK_EVENT, { detail: payload }));
}

/** 批量选集下载（#976）：一次性将多集加入下载队列，无需逐集弹窗确认 */
export function enqueueBatchDownloads(items: AddDownloadPayload[]): void {
  if (items.length === 0) return;
  window.dispatchEvent(new CustomEvent(ADD_BATCH_EVENT, { detail: items }));
}

/** header 等处调用：打开下载管理器 */
export function requestShowDownloadManager(): void {
  window.dispatchEvent(new CustomEvent(SHOW_MANAGER_EVENT));
}
