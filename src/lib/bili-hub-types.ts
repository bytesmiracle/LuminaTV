export type BiliHubCategoryId =
  | 'popular'
  | 'weekly'
  | 'doc'
  | 'tech'
  | 'knowledge'
  | 'food'
  | 'game'
  | 'fun';

export interface BiliHubCategoryMeta {
  id: BiliHubCategoryId;
  label: string;
  desc: string;
  rid?: number;
}

export const BILI_HUB_CATEGORIES: BiliHubCategoryMeta[] = [
  { id: 'popular', label: '全站热门', desc: 'B站实时综合热门视频' },
  { id: 'weekly', label: '每周必看', desc: 'B站官方精选每周必看合集' },
  { id: 'doc', label: '纪录片', desc: '人文自然与深度纪实', rid: 177 },
  { id: 'tech', label: '科技数码', desc: '数码评测与前沿科技', rid: 188 },
  { id: 'knowledge', label: '知识科普', desc: '科学人文与实用干货', rid: 36 },
  { id: 'food', label: '美食探店', desc: '烹饪教程与街头美食', rid: 211 },
  { id: 'game', label: '游戏实况', desc: '热门游戏攻略与精彩集锦', rid: 4 },
  { id: 'fun', label: '搞笑娱乐', desc: '轻松解压与趣味整活', rid: 138 },
];

export interface BiliHubItem {
  bvid: string;
  title: string;
  cover: string;
  author: string;
  duration: string;
  playCount: number;
  pubDate: number;
  tname: string;
  desc: string;
}

export interface BiliHubResponse {
  items: BiliHubItem[];
  page: number;
  hasMore: boolean;
  category: BiliHubCategoryId;
  query: string;
  weeklyLabel?: string;
}
