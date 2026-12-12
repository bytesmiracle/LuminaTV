export const BILI_RECAP_SOURCE_KEY = 'recap_bili';
export const BILI_RECAP_SOURCE_NAME = '剧集速看';

export type RecapCategoryId =
  | 'all'
  | 'domestic'
  | 'costume'
  | 'suspense'
  | 'us'
  | 'kr'
  | 'anime';

export type RecapDurationFilter = '4' | '3' | '0';
export type RecapSortOrder = 'totalrank' | 'pubdate' | 'click';

export interface RecapCategoryMeta {
  id: RecapCategoryId;
  label: string;
  keyword: string;
  tids: number;
}

export const RECAP_CATEGORIES: readonly RecapCategoryMeta[] = [
  { id: 'all', label: '全部热剧', keyword: '一口气看完 电视剧', tids: 181 },
  { id: 'domestic', label: '国产剧', keyword: '一口气看完 国产剧', tids: 181 },
  { id: 'costume', label: '古装仙侠', keyword: '一口气看完 古装剧', tids: 181 },
  { id: 'suspense', label: '悬疑刑侦', keyword: '一口气看完 悬疑剧', tids: 181 },
  { id: 'us', label: '美剧英剧', keyword: '一口气看完 美剧', tids: 181 },
  { id: 'kr', label: '韩剧日剧', keyword: '一口气看完 韩剧', tids: 181 },
  { id: 'anime', label: '动漫番剧', keyword: '一口气看完 动漫 全集', tids: 0 },
];

export const RECAP_DURATION_OPTIONS: ReadonlyArray<{ value: RecapDurationFilter; label: string }> = [
  { value: '4', label: '超长全集 (60分+)' },
  { value: '3', label: '中长精讲 (30~60分)' },
  { value: '0', label: '不限时长' },
];

export const RECAP_SORT_OPTIONS: ReadonlyArray<{ value: RecapSortOrder; label: string }> = [
  { value: 'totalrank', label: '综合推荐' },
  { value: 'pubdate', label: '最新发布' },
  { value: 'click', label: '最多播放' },
];

export interface RecapVideoItem {
  id: string;
  bvid: string;
  title: string;
  cover: string;
  author: string;
  duration: string;
  playCount: number;
  pubdate: number;
  year?: string;
  description?: string;
}

export interface RecapListResponse {
  items: RecapVideoItem[];
  hasMore: boolean;
  total: number;
  page: number;
}
