'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import {
  useAppStore,
  resolveSource,
  isSourceDisabled,
  isInDisabledSubscription,
  isAdultSourceConfig,
} from '@/lib/store';
import { cn } from '@/lib/utils';
import { trySwitchVodMiniPlayer, useMiniPlayerStore } from '@/lib/mini-player';
import { tryOpenDesktopVodWindow } from '@/lib/desktop-window';
import type { DoubanItem, SourceConfig } from '@/lib/types';
import { useToast } from './toast';
import {
  DOUBAN_NAME_MAX_LENGTH,
  MAX_DOUBAN_CATEGORIES,
  type DoubanCategory,
} from '@/lib/douban-categories';
import { DoubanCard } from './video-card';
import { SmartImage } from './smart-image';
import { columnsForDiscoverWidth } from '@/lib/grid-fill';
import { matchesSportsSubFilter, sortFastVodSources, type SportsSubFilter } from '@/lib/latest-aggregate';
import {
  getPortalLatestSnapshot,
  setPortalLatestSnapshot,
  type PortalLatestSnapshot,
} from '@/lib/smart-cache';
import { ErrorState } from './states';
import { useGridColumns } from './use-grid-columns';
import { DramaRecapView } from './recap-view';
import { BiliHubView } from './bili-hub-view';
import { YouTubeHubView } from './youtube-hub-view';
import { useTvMode } from './tv-shell';

const LATEST_CATEGORY = '__latest__';
const COMMENTARY_CATEGORY = '__commentary__';
const RECAP_CATEGORY_ALIAS = '__recap__';
const PLATFORM_CATEGORY = '__platform__';
const BILI_HUB_CATEGORY = '__bili__';
const YOUTUBE_HUB_CATEGORY = '__youtube__';

const IS_ANDROID_EXPORT = process.env.NEXT_PUBLIC_ANDROID_EXPORT === '1';

const CATEGORIES = [
  { label: '电影', value: '电影' },
  { label: '剧集', value: '电视剧' },
  { label: '动漫', value: '动漫' },
  { label: '综艺', value: '综艺' },
  { label: '纪录片', value: '纪录片' },
  { label: '体育', value: '体育' },
  { label: '平台热播', value: PLATFORM_CATEGORY },
  { label: '最新入库', value: LATEST_CATEGORY },
  { label: '影视解说', value: COMMENTARY_CATEGORY },
  ...(IS_ANDROID_EXPORT ? [] : [
    { label: 'B站精选', value: BILI_HUB_CATEGORY },
    { label: 'YouTube', value: YOUTUBE_HUB_CATEGORY },
  ]),
];

type PlatformId = '腾讯视频' | '爱奇艺' | '优酷' | '芒果TV' | '哔哩哔哩' | 'Netflix';

const PLATFORM_OPTIONS: Array<{ id: PlatformId; label: string }> = [
  { id: '腾讯视频', label: '腾讯视频' },
  { id: '爱奇艺', label: '爱奇艺' },
  { id: '优酷', label: '优酷' },
  { id: '芒果TV', label: '芒果TV' },
  { id: '哔哩哔哩', label: '哔哩哔哩' },
  { id: 'Netflix', label: 'Netflix' },
];

const LATEST_TYPE_FILTERS = [
  { label: '全部', match: () => true },
  { label: '电影', match: (t: string) => /电影|片/.test(t) && !/纪录/.test(t) },
  { label: '剧集', match: (t: string) => /剧|连续/.test(t) },
  { label: '动漫', match: (t: string) => /动漫|动画|番/.test(t) },
  { label: '综艺', match: (t: string) => /综艺|真人秀|脱口秀/.test(t) },
  { label: '纪录片', match: (t: string) => /纪录/.test(t) },
  { label: '体育', match: (t: string) => /体育|足球|篮球|NBA|赛事|运动/.test(t) },
];

const SPORTS_SUB_FILTERS: ReadonlyArray<{ label: string; value: SportsSubFilter }> = [
  { label: '全部', value: 'all' },
  { label: '篮球', value: 'basketball' },
  { label: 'NBA', value: 'nba' },
  { label: 'CBA', value: 'cba' },
  { label: '足球', value: 'football' },
  { label: '青少年', value: 'youth' },
  { label: '其他赛事', value: 'other' },
];

const GENRE_OPTIONS = [
  '剧情', '科幻', '动作', '喜剧', '爱情', '冒险', '悬疑', '惊悚', '恐怖',
  '奇幻', '动画', '犯罪', '战争', '家庭', '古装', '武侠', '历史', '传记',
  '音乐', '歌舞', '灾难', '西部', '运动', '短片', '真人秀', '脱口秀',
];

const YEAR_OPTIONS = [
  { label: '全部', value: '' },
  { label: '近三年', value: '2024,2026' },
  { label: '2026', value: '2026,2026' },
  { label: '2025', value: '2025,2025' },
  { label: '2024', value: '2024,2024' },
  { label: '2023', value: '2023,2023' },
  { label: '2022', value: '2022,2022' },
  { label: '2021', value: '2021,2021' },
  { label: '2020', value: '2020,2020' },
  { label: '2019', value: '2019,2019' },
  { label: '2018', value: '2018,2018' },
  { label: '2017', value: '2017,2017' },
  { label: '20年代', value: '2020,2029' },
  { label: '10年代', value: '2010,2019' },
  { label: '00年代', value: '2000,2009' },
  { label: '90年代', value: '1990,1999' },
  { label: '80年代', value: '1980,1989' },
  { label: '70年代', value: '1970,1979' },
  { label: '更早', value: '1900,1969' },
];

const COUNTRY_OPTIONS = [
  '欧美', '美国', '中国大陆', '中国香港', '中国台湾', '日本', '韩国',
  '英国', '法国', '德国', '印度', '泰国', '加拿大', '俄罗斯',
  '意大利', '西班牙', '澳大利亚', '瑞典', '巴西',
];

const SORT_OPTIONS: Array<{ label: string; value: 'U' | 'T' | 'S' | 'R' }> = [
  { label: '近期热门', value: 'U' },
  { label: '标记最多', value: 'T' },
  { label: '评分最高', value: 'S' },
  { label: '最新上映', value: 'R' },
];

const SCORE_FILTERS = [
  { label: '全部评分', value: '0,10' },
  { label: '7分+', value: '7,10' },
  { label: '8分+', value: '8,10' },
  { label: '8.5分+', value: '8.5,10' },
];
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 首页推荐区：数据源由设置决定（豆瓣热门 / Bangumi 新番放送 / 影视热榜）；从顶栏「点播」进入时强制展示完整电影/剧集多维片库 */
export function RecommendSection({
  onPick,
  initialCategory,
  initialCustomCategory,
  forceCatalog = false,
}: {
  onPick: (title: string) => void;
  initialCategory?: string;
  initialCustomCategory?: DoubanCategory;
  forceCatalog?: boolean;
}) {
  const doubanEnabled = useAppStore((s) => s.doubanEnabled);
  const recommendSource = useAppStore((s) => s.recommendSource);

  if (forceCatalog) {
    return (
      <DoubanView
        onPick={onPick}
        initialCategory={initialCategory}
        initialCustomCategory={initialCustomCategory}
      />
    );
  }
  if (!doubanEnabled) return null;
  if (recommendSource === 'bangumi' && !initialCategory) return <BangumiView onPick={onPick} />;
  if (recommendSource === 'hot-list' && !initialCategory) return <HotListView onPick={onPick} />;
  return (
    <DoubanView
      onPick={onPick}
      initialCategory={initialCategory}
      initialCustomCategory={initialCustomCategory}
    />
  );
}

/**
 * 豆瓣多维片库筛选：大类 × 类型（支持单/多选）× 年代 × 地区 × 排序 × 评分区间 + 分页加载。
 */
function DoubanView({
  onPick,
  initialCategory,
  initialCustomCategory,
}: {
  onPick: (title: string) => void;
  initialCategory?: string;
  initialCustomCategory?: DoubanCategory;
}) {
  const { toast } = useToast();
  const tvActive = useTvMode();
  const doubanCategories = useAppStore((s) => s.doubanCategories);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [category, setCategory] = useState(
    initialCustomCategory
      ? initialCustomCategory.type === 'tv'
        ? '电视剧'
        : '电影'
      : initialCategory === RECAP_CATEGORY_ALIAS
        ? COMMENTARY_CATEGORY
        : initialCategory || '电影'
  );
  const [commentaryTab, setCommentaryTab] = useState<'drama' | 'movie'>(
    IS_ANDROID_EXPORT || initialCategory === COMMENTARY_CATEGORY ? 'movie' : 'drama'
  );
  useEffect(() => {
    if (initialCustomCategory) {
      setCategory(initialCustomCategory.type === 'tv' ? '电视剧' : '电影');
      setGenres(initialCustomCategory.genres ?? []);
      setMultiGenre((initialCustomCategory.genres?.length ?? 0) > 1);
      setCountry(initialCustomCategory.countries ?? '');
      setYearRange(initialCustomCategory.yearRange ?? '');
      setSort(initialCustomCategory.sort ?? 'U');
      setScoreRange(initialCustomCategory.scoreRange ?? '0,10');
      return;
    }
    if (initialCategory === RECAP_CATEGORY_ALIAS) {
      setCategory(COMMENTARY_CATEGORY);
      setCommentaryTab(IS_ANDROID_EXPORT ? 'movie' : 'drama');
      return;
    }
    if (initialCategory === COMMENTARY_CATEGORY) {
      setCategory(COMMENTARY_CATEGORY);
      setCommentaryTab('movie');
      return;
    }
    if (initialCategory) setCategory(initialCategory);
  }, [initialCategory, initialCustomCategory]);
  const [genres, setGenres] = useState<string[]>(initialCustomCategory?.genres ?? []);
  const [multiGenre, setMultiGenre] = useState((initialCustomCategory?.genres?.length ?? 0) > 1);
  const [yearRange, setYearRange] = useState(initialCustomCategory?.yearRange ?? '');
  const [country, setCountry] = useState(initialCustomCategory?.countries ?? '');
  const [sort, setSort] = useState<'U' | 'T' | 'S' | 'R'>(initialCustomCategory?.sort ?? 'U');
  const [scoreRange, setScoreRange] = useState(initialCustomCategory?.scoreRange ?? '0,10');
  const [sportsTab, setSportsTab] = useState<'discover' | 'matches'>('discover');
  const [savingHomeCat, setSavingHomeCat] = useState(false);
  const [homeCatName, setHomeCatName] = useState('');

  const genresParam = genres.join(',');
  const hasFilters =
    genres.length > 0 || yearRange !== '' || country !== '' || sort !== 'U' || scoreRange !== '0,10';

  const query = useInfiniteQuery({
    queryKey: ['douban-discover', category, genresParam, country, yearRange, sort, scoreRange],
    queryFn: ({ pageParam, signal }) =>
      api.doubanDiscover(
        {
          category,
          genres: genresParam || undefined,
          countries: country || undefined,
          yearRange: yearRange || undefined,
          sort,
          range: scoreRange,
          start: pageParam,
        },
        signal
      ),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length * 40 : undefined),
    enabled:
      category !== LATEST_CATEGORY &&
      category !== COMMENTARY_CATEGORY &&
      category !== PLATFORM_CATEGORY &&
      !(category === '体育' && sportsTab === 'matches'),
    staleTime: 5 * 60_000,
  });

  // 跨页去重（豆瓣分页偶尔有边界重复条目）
  const items = useMemo(() => {
    const seen = new Set<string>();
    const list: DoubanItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [query.data]);

  const toggleGenre = (g: string) => {
    if (!multiGenre) {
      setGenres((prev) => (prev.length === 1 && prev[0] === g ? [] : [g]));
      return;
    }
    setGenres((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  };

  const [resetNonce, setResetNonce] = useState(0);
  const [subDirty, setSubDirty] = useState(false);

  const resetFilters = () => {
    setGenres([]);
    setMultiGenre(false);
    setYearRange('');
    setCountry('');
    setSort('U');
    setScoreRange('0,10');
    setResetNonce((n) => n + 1);
  };

  const isSubTab =
    category === PLATFORM_CATEGORY ||
    category === LATEST_CATEGORY ||
    category === COMMENTARY_CATEGORY ||
    (category === '体育' && sportsTab === 'matches');
  const canReset = isSubTab ? subDirty : hasFilters || multiGenre;

  const suggestedCatName = useMemo(() => {
    const parts = [country, ...genres, scoreRange !== '0,10' ? `${scoreRange.split(',')[0]}分+` : ''].filter(Boolean);
    const base = parts.join('·') || (category === '电视剧' ? '精选剧集' : '精选电影');
    return base.slice(0, DOUBAN_NAME_MAX_LENGTH);
  }, [country, genres, scoreRange, category]);

  const saveAsHomeCategory = () => {
    if (doubanCategories.length >= MAX_DOUBAN_CATEGORIES) {
      toast(`最多保存 ${MAX_DOUBAN_CATEGORIES} 个首页自定义栏目`, 'warning');
      return;
    }
    const name = (homeCatName.trim() || suggestedCatName).slice(0, DOUBAN_NAME_MAX_LENGTH);
    const nextCat: DoubanCategory = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      type: category === '电视剧' || category === '综艺' || category === '纪录片' ? 'tv' : 'movie',
      tag: country || genres[0] || '热门',
      ...(genres.length > 0 ? { genres: [...genres] } : {}),
      ...(country ? { countries: country } : {}),
      ...(yearRange ? { yearRange } : {}),
      ...(sort !== 'U' ? { sort } : {}),
      ...(scoreRange !== '0,10' ? { scoreRange } : {}),
    };
    updateSettings({ doubanCategories: [...doubanCategories, nextCat] });
    setSavingHomeCat(false);
    setHomeCatName('');
    toast(`已将「${name}」保存到首页自定义栏目`, 'success');
  };

  return (
    <section aria-label="影视分类筛选">
      {/* 顶部大类切换 + 存为首页栏目 + 清空筛选（TV 模式仅保留超大分类切换胶囊，隐藏复杂 PC 工具按钮） */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className={cn('flex flex-wrap items-center gap-1 bg-chip rounded-xl', tvActive ? 'p-1.5 gap-2' : 'p-0.5 rounded-lg')}>
          {CATEGORIES.map((c) => (
            <TypeButton key={c.value} active={category === c.value} onClick={() => setCategory(c.value)}>
              {c.label}
            </TypeButton>
          ))}
        </div>
        {tvActive && (
          <button
            type="button"
            data-tv-focus="1"
            onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-tv-search', { detail: { scope: 'vod' } }))}
            className="px-4 py-2 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium shrink-0"
          >
            遥控搜片
          </button>
        )}
        {!tvActive && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!isSubTab && (
            <button
              type="button"
              onClick={() => {
                setHomeCatName(suggestedCatName);
                setSavingHomeCat((v) => !v);
              }}
              className={cn(
                'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs transition-colors shrink-0',
                savingHomeCat
                  ? 'border-accent bg-accent/15 text-accent font-medium'
                  : 'border-line/70 bg-chip text-muted hover:text-content hover:border-accent/50'
              )}
              title="把当前多条件筛选（类型/地区/年代/排序/评分）保存为首页自定义栏目"
            >
              + 存为首页栏目
            </button>
          )}
          <button
            type="button"
            onClick={resetFilters}
            disabled={!canReset}
            className={cn(
              'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs transition-colors shrink-0',
              canReset
                ? 'border-accent/50 bg-accent/10 text-accent hover:bg-accent hover:text-white font-medium'
                : 'border-line/70 bg-chip text-faint opacity-70 cursor-default'
            )}
            title="清空当前分类下的所有筛选条件，恢复默认初始状态"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            清空筛选
          </button>
          </div>
        )}
      </div>

      {!isSubTab && savingHomeCat && (
        <div className="mb-3 rounded-xl border border-accent/40 bg-accent/5 px-3.5 py-2.5 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted shrink-0">保存组合筛选为首页栏目名称：</span>
          <input
            type="text"
            maxLength={DOUBAN_NAME_MAX_LENGTH}
            value={homeCatName}
            onChange={(e) => setHomeCatName(e.target.value)}
            placeholder={suggestedCatName}
            className="input h-8 w-44 text-xs"
          />
          <button type="button" onClick={saveAsHomeCategory} className="btn-primary btn-sm">
            确认保存
          </button>
          <button type="button" onClick={() => setSavingHomeCat(false)} className="btn-ghost btn-sm">
            取消
          </button>
        </div>
      )}

      {category === '体育' && (
        <div className="mb-3 inline-flex items-center gap-1 bg-chip rounded-lg p-0.5 text-xs">
          <TypeButton active={sportsTab === 'discover'} onClick={() => setSportsTab('discover')}>
            体育影视（豆瓣）
          </TypeButton>
          <TypeButton active={sportsTab === 'matches'} onClick={() => setSportsTab('matches')}>
            体育赛事回放（采集站）
          </TypeButton>
        </div>
      )}

      {category === COMMENTARY_CATEGORY && !IS_ANDROID_EXPORT && (
        <div className="mb-3 inline-flex items-center gap-1 bg-chip rounded-lg p-0.5 text-xs">
          <TypeButton active={commentaryTab === 'drama'} onClick={() => setCommentaryTab('drama')}>
            剧集速看（全集解说）
          </TypeButton>
          <TypeButton active={commentaryTab === 'movie'} onClick={() => setCommentaryTab('movie')}>
            电影解说（采集站）
          </TypeButton>
        </div>
      )}

      {category === BILI_HUB_CATEGORY ? (
        <BiliHubView />
      ) : category === YOUTUBE_HUB_CATEGORY ? (
        <YouTubeHubView />
      ) : category === PLATFORM_CATEGORY ? (
        <PlatformHotView onPick={onPick} resetNonce={resetNonce} onDirtyChange={setSubDirty} />
      ) : category === COMMENTARY_CATEGORY && commentaryTab === 'drama' ? (
        <DramaRecapView resetNonce={resetNonce} onDirtyChange={setSubDirty} />
      ) : category === LATEST_CATEGORY || category === COMMENTARY_CATEGORY || (category === '体育' && sportsTab === 'matches') ? (
        <LatestSourcesView
          onPick={onPick}
          mode={category === COMMENTARY_CATEGORY ? 'commentary' : category === '体育' ? 'sports' : 'latest'}
          resetNonce={resetNonce}
          onDirtyChange={setSubDirty}
        />
      ) : (
        <>
          {/* 多维组合筛选面板（TV 遥控模式隐藏复杂多排筛选，直达大海报网格） */}
          {!tvActive && (
      <div className="bg-surface/60 border border-line rounded-xl px-3.5 py-2.5 mb-4 divide-y divide-line/60 text-xs">
        {/* 类型 */}
        <FilterRow
          label="类型"
          extra={
            <button
              type="button"
              onClick={() => {
                setMultiGenre((v) => {
                  const next = !v;
                  if (!next && genres.length > 1) setGenres([genres[0]]);
                  return next;
                });
              }}
              className={cn(
                'ml-1 px-2 py-0.5 rounded border text-xs transition-colors shrink-0',
                multiGenre
                  ? 'border-accent/50 bg-accent/15 text-accent font-medium'
                  : 'border-line text-faint hover:text-content'
              )}
              title="切换类型单选/多选"
            >
              {multiGenre ? '多选中' : '多选'}
            </button>
          }
        >
          <FilterTag active={genres.length === 0} onClick={() => setGenres([])}>
            全部
          </FilterTag>
          {GENRE_OPTIONS.map((g) => (
            <FilterTag key={g} active={genres.includes(g)} onClick={() => toggleGenre(g)}>
              {g}
            </FilterTag>
          ))}
        </FilterRow>

        {/* 年代 */}
        <FilterRow label="年代">
          {YEAR_OPTIONS.map((y) => (
            <FilterTag key={y.label} active={yearRange === y.value} onClick={() => setYearRange(y.value)}>
              {y.label}
            </FilterTag>
          ))}
        </FilterRow>

        {/* 地区 */}
        <FilterRow label="地区">
          <FilterTag active={country === ''} onClick={() => setCountry('')}>
            全部
          </FilterTag>
          {COUNTRY_OPTIONS.map((c) => (
            <FilterTag key={c} active={country === c} onClick={() => setCountry(country === c ? '' : c)}>
              {c}
            </FilterTag>
          ))}
        </FilterRow>

        {/* 排序 & 评分 */}
        <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-faint mr-1.5 shrink-0">排序：</span>
            {SORT_OPTIONS.map((s) => (
              <FilterTag key={s.value} active={sort === s.value} onClick={() => setSort(s.value)}>
                {s.label}
              </FilterTag>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-faint mr-1 shrink-0">
              <span className="text-amber-500">★</span> 评分：
            </span>
            {SCORE_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setScoreRange(f.value)}
                className={cn(
                  'px-2 py-0.5 rounded transition-colors border',
                  scoreRange === f.value
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-500 font-medium'
                    : 'border-transparent text-muted hover:text-content hover:bg-hover'
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>
          )}

      {query.isError ? (
        <ErrorState
          message="推荐内容加载失败，可稍后重试或在设置中关闭"
          onRetry={() => void query.refetch()}
        />
      ) : query.isLoading ? (
        <GridSkeleton />
      ) : items.length === 0 ? (
        <p className="text-center text-sm text-faint py-10">当前筛选条件下暂无影片，试试放宽年代或地区</p>
      ) : (
        <>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {items.map((item) => (
              <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
            ))}
          </div>
          {query.hasNextPage && (
            <div className="flex justify-center mt-5">
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? '加载中…' : `加载更多（已显示 ${items.length} 部）`}
              </button>
            </div>
          )}
        </>
      )}
        </>
      )}
    </section>
  );
}

/**
 * 各大视频平台（腾讯视频 / 爱奇艺 / 优酷 / 芒果TV / 哔哩哔哩 / Netflix）热播剧与热播电影专区
 */
function PlatformHotView({
  onPick,
  resetNonce,
  onDirtyChange,
}: {
  onPick: (title: string) => void;
  resetNonce: number;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [platform, setPlatform] = useState<PlatformId>('腾讯视频');
  const [kind, setKind] = useState<'tv' | 'movie'>('tv');
  const [sort, setSort] = useState<'U' | 'R' | 'S'>('U');

  useEffect(() => {
    if (resetNonce === 0) return;
    setPlatform('腾讯视频');
    setKind('tv');
    setSort('U');
  }, [resetNonce]);

  useEffect(() => {
    onDirtyChange(platform !== '腾讯视频' || kind !== 'tv' || sort !== 'U');
  }, [platform, kind, sort, onDirtyChange]);

  const query = useInfiniteQuery({
    queryKey: ['platform-hot-discover', platform, kind, sort],
    queryFn: ({ pageParam, signal }) =>
      api.platformHot({ platform, kind, sort, start: pageParam, count: 24 }, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length * 24 : undefined),
    staleTime: 10 * 60_000,
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const list: DoubanItem[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [query.data]);

  return (
    <div>
      <div className="bg-surface/60 border border-line rounded-xl px-3.5 py-2.5 mb-4 space-y-2 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-faint mr-1.5 shrink-0">平台：</span>
          {PLATFORM_OPTIONS.map((p) => (
            <FilterTag key={p.id} active={platform === p.id} onClick={() => setPlatform(p.id)}>
              {p.label}
            </FilterTag>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-line/60">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-faint mr-1.5 shrink-0">类型：</span>
            <FilterTag active={kind === 'tv'} onClick={() => setKind('tv')}>
              热播剧
            </FilterTag>
            <FilterTag active={kind === 'movie'} onClick={() => setKind('movie')}>
              热播电影
            </FilterTag>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-faint mr-1.5 shrink-0">排序：</span>
            <FilterTag active={sort === 'U'} onClick={() => setSort('U')}>
              近期热播
            </FilterTag>
            <FilterTag active={sort === 'R'} onClick={() => setSort('R')}>
              最新上线
            </FilterTag>
            <FilterTag active={sort === 'S'} onClick={() => setSort('S')}>
              高分口碑
            </FilterTag>
          </div>
        </div>
      </div>

      {query.isError ? (
        <ErrorState message="平台热播加载失败，请稍后重试" onRetry={() => void query.refetch()} />
      ) : query.isLoading ? (
        <GridSkeleton />
      ) : items.length === 0 ? (
        <p className="text-center text-sm text-faint py-10">
          {platform} 当前暂无更多{kind === 'tv' ? '热播剧' : '热播电影'}，试试切换其他平台或类型
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {items.map((item) => (
              <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
            ))}
          </div>
          {query.hasNextPage && (
            <div className="flex justify-center mt-5">
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? '加载中…' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** 采集站「最新入库」视图：直接拉取已启用主力源站按 vod_time 倒序的最新更新，点开必有可播资源 */
const LATEST_QUALITY_FILTERS = [
  { label: '全部', value: 'all' },
  { label: '高清 (HD/1080P/4K)', value: 'hd' },
  { label: '排除枪版', value: 'no-cam' },
] as const;

const CAM_RE = /(?:^|[^a-z])(tc|ts|cam|hdtc|hdts)(?:$|[^a-z])|枪版|抢先|尝鲜/i;
const HD_RE = /4k|2160|1080|蓝光|超清|原画|(?:^|[^a-z])(hd|bd)(?:$|[^a-z])/i;

function LatestSourcesView({
  onPick,
  mode = 'latest',
  resetNonce,
  onDirtyChange,
}: {
  onPick: (title: string) => void;
  mode?: 'latest' | 'commentary' | 'sports';
  resetNonce: number;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [typeFilter, setTypeFilter] = useState('全部');
  const [sportsFilter, setSportsFilter] = useState<SportsSubFilter>('all');
  const [qualityFilter, setQualityFilter] = useState<'all' | 'hd' | 'no-cam'>('all');

  useEffect(() => {
    setTypeFilter('全部');
    setSportsFilter('all');
    setQualityFilter('all');
  }, [mode]);

  useEffect(() => {
    if (resetNonce === 0) return;
    setTypeFilter('全部');
    setSportsFilter('all');
    setQualityFilter('all');
  }, [resetNonce]);

  useEffect(() => {
    const dirty =
      mode === 'commentary'
        ? qualityFilter !== 'all'
        : mode === 'sports'
          ? sportsFilter !== 'all' || qualityFilter !== 'all'
          : typeFilter !== '全部' || qualityFilter !== 'all';
    onDirtyChange(dirty);
  }, [typeFilter, sportsFilter, qualityFilter, mode, onDirtyChange]);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const originalCover = useAppStore((s) => s.coverAspect === 'original');

  const activeSources = useMemo(() => {
    const seen = new Set<string>();
    const list = selectedKeys
      .filter(
        (key) =>
          !isSourceDisabled({ sourceHealth }, key) &&
          !isInDisabledSubscription({ subscriptions }, key)
      )
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is SourceConfig => {
        if (!s || seen.has(s.key)) return false;
        if (yellowFilter && isAdultSourceConfig(s)) return false;
        seen.add(s.key);
        return true;
      });
    // 优先使用健康且延迟最低的非成人主力源，避免前几位是成人源或慢源导致最新入库为空
    return sortFastVodSources(list, sourceHealth);
  }, [selectedKeys, customAPIs, envSources, sourceHealth, subscriptions, yellowFilter]);

  const sourceLimit = mode === 'latest' ? 8 : mode === 'sports' ? 24 : 12;
  const sourceKeySig = activeSources
    .slice(0, sourceLimit)
    .map((s) => s.key)
    .join(',');

  const [cachedSnap, setCachedSnap] = useState<(PortalLatestSnapshot & { needsBackgroundRefresh: boolean }) | null>(null);
  const activeSportsFilter: SportsSubFilter = mode === 'sports' ? sportsFilter : 'all';

  useEffect(() => {
    let active = true;
    setCachedSnap(null);
    void getPortalLatestSnapshot(mode, yellowFilter, activeSportsFilter).then((snap) => {
      if (active) setCachedSnap(snap);
    });
    return () => {
      active = false;
    };
  }, [mode, yellowFilter, activeSportsFilter]);

  const query = useInfiniteQuery({
    queryKey: ['latest-sources', mode, activeSportsFilter, sourceKeySig, yellowFilter],
    queryFn: async ({ pageParam, signal }) => {
      const slice = activeSources.slice(0, sourceLimit);
      const res = await api.latest(slice, pageParam, yellowFilter, signal, mode, mode === 'sports' ? activeSportsFilter : undefined);
      if (pageParam === 1 && res.items.length > 0) {
        void setPortalLatestSnapshot(mode, yellowFilter, res, sourceKeySig, activeSportsFilter);
      }
      return res;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length + 1 : undefined),
    enabled: activeSources.length > 0,
    staleTime: 3 * 60_000,
    placeholderData: (prev) => prev,
  });

  const allItems = useMemo(() => {
    const pages = query.data?.pages;
    if (!pages?.length) return cachedSnap?.items ?? [];
    const seen = new Set<string>();
    const list = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (seen.has(item.title)) continue;
        seen.add(item.title);
        list.push(item);
      }
    }
    return list;
  }, [query.data, cachedSnap]);

  const items = useMemo(() => {
    const matcher =
      mode === 'latest'
        ? (LATEST_TYPE_FILTERS.find((f) => f.label === typeFilter)?.match ?? (() => true))
        : () => true;
    return allItems.filter((item) => {
      if (mode === 'sports') {
        if (!matchesSportsSubFilter(item, activeSportsFilter)) return false;
      } else if (!matcher(item.typeName || '')) {
        return false;
      }
      const r = item.remarks || '';
      if (qualityFilter === 'no-cam') return !CAM_RE.test(r);
      if (qualityFilter === 'hd') return !CAM_RE.test(r) && HD_RE.test(r);
      return true;
    });
  }, [allItems, typeFilter, activeSportsFilter, qualityFilter, mode]);

  if (activeSources.length === 0) {
    return (
      <p className="text-center text-sm text-faint py-10">
        暂无已启用的点播源，请先在右上角「设置 → 点播源」中勾选采集站
      </p>
    );
  }

  return (
    <div>
      <div className="bg-surface/60 border border-line rounded-xl px-3.5 py-2.5 mb-4 space-y-2 text-xs">
        {mode === 'sports' ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-faint mr-1 shrink-0">赛事：</span>
              {SPORTS_SUB_FILTERS.map((f) => (
                <FilterTag key={f.value} active={sportsFilter === f.value} onClick={() => setSportsFilter(f.value)}>
                  {f.label}
                </FilterTag>
              ))}
            </div>
            <span className="text-xs text-faint">
              按小类精准采集已启用资源站 · 点击直接播放
            </span>
          </div>
        ) : mode === 'latest' ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-faint mr-1 shrink-0">分类：</span>
              {LATEST_TYPE_FILTERS.map((f) => (
                <FilterTag key={f.label} active={typeFilter === f.label} onClick={() => setTypeFilter(f.label)}>
                  {f.label}
                </FilterTag>
              ))}
            </div>
            <span className="text-xs text-faint">
              {`按采集站实时入库时间倒序 · 已聚合前 ${Math.min(activeSources.length, 8)} 个主力源`}
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-content font-medium">电影解说专区</span>
            <span className="text-xs text-faint">
              自动聚合已启用源的「影视解说 / 电影解说」分类 · 点击直接秒播
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-line/60">
          <span className="text-faint mr-1 shrink-0">画质：</span>
          {LATEST_QUALITY_FILTERS.map((f) => (
            <FilterTag
              key={f.value}
              active={qualityFilter === f.value}
              onClick={() => setQualityFilter(f.value)}
            >
              {f.label}
            </FilterTag>
          ))}
        </div>
      </div>

      {query.isError && allItems.length === 0 ? (
        <ErrorState
          message={
            mode === 'commentary'
              ? '影视解说拉取失败，请稍后重试'
              : mode === 'sports'
                ? '体育赛事拉取失败，请稍后重试'
                : '采集站最新入库拉取失败，请稍后重试'
          }
          onRetry={() => void query.refetch()}
        />
      ) : query.isLoading && allItems.length === 0 ? (
        <GridSkeleton />
      ) : items.length === 0 ? (
        <p className="text-center text-sm text-faint py-10">
          {mode === 'commentary'
            ? '当前已启用的点播源暂未包含影视解说分类'
            : mode === 'sports'
              ? '当前已启用的点播源暂未包含体育赛事分类，可切换「体育影视（豆瓣）」观看'
              : '当前分类暂无最新入库影片'}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {items.map((item) =>
              (mode === 'commentary' || mode === 'sports') && item.sourceKey && item.vodId ? (
                <Link
                  key={item.id}
                  href={`/watch?source=${encodeURIComponent(item.sourceKey)}&id=${encodeURIComponent(item.vodId)}&index=0&title=${encodeURIComponent(item.title)}`}
                  onClick={(e) => {
                    const watchHref = `/watch?source=${encodeURIComponent(item.sourceKey)}&id=${encodeURIComponent(item.vodId)}&index=0&title=${encodeURIComponent(item.title)}`;
                    if (tryOpenDesktopVodWindow(watchHref, item.title)) {
                      e.preventDefault();
                      return;
                    }
                    const curVod = useMiniPlayerStore.getState().vod;
                    if (curVod && !curVod.mvId && !curVod.shortsId && item.sourceKey && item.vodId) {
                      e.preventDefault();
                      void trySwitchVodMiniPlayer({
                        sourceKey: item.sourceKey,
                        vodId: item.vodId,
                        title: item.title,
                        watchHref,
                        index: 0,
                      });
                    }
                  }}
                  className="card cursor-pointer hover:scale-[1.03] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <div className={cn('relative aspect-[2/3]', originalCover ? 'bg-black/45' : 'bg-chip')}>
                    {item.cover ? (
                      <SmartImage
                        url={item.cover}
                        mode={imageProxyMode}
                        customProxy={customImageProxy}
                        alt={item.title}
                        className={originalCover ? 'w-full h-full object-contain' : 'w-full h-full object-cover'}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-faint text-xs">
                        {mode === 'sports' ? '体育赛事' : '影视解说'}
                      </div>
                    )}
                    <span className="absolute top-1.5 left-1.5 tag bg-accent/90 text-on-accent font-medium">
                      {mode === 'sports' ? '赛事' : '解说'}
                    </span>
                    {item.remarks && (
                      <span className="absolute top-1.5 right-1.5 max-w-[65%] truncate tag bg-black/75 text-white font-medium">
                        {item.remarks}
                      </span>
                    )}
                  </div>
                  <div className="p-2">
                    <div className="text-xs font-medium text-content truncate" title={item.title}>
                      {item.title}
                    </div>
                    <div className="text-xs text-faint truncate mt-0.5">
                      {item.sourceName}
                      {item.year ? ` · ${item.year}` : ''}
                    </div>
                  </div>
                </Link>
              ) : (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onPick(item.title)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onPick(item.title);
                    }
                  }}
                  className="card cursor-pointer hover:scale-[1.03] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                <div className="relative aspect-[2/3] bg-chip">
                  {item.cover ? (
                    <SmartImage
                      url={item.cover}
                      mode={imageProxyMode}
                      customProxy={customImageProxy}
                      alt={item.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-faint text-xs">
                      暂无封面
                    </div>
                  )}
                  {item.sourceCount > 1 && (
                    <span className="absolute top-1.5 left-1.5 tag bg-accent/90 text-on-accent font-medium">
                      {item.sourceCount}源
                    </span>
                  )}
                  {item.remarks && (
                    <span className="absolute top-1.5 right-1.5 max-w-[75%] truncate tag bg-black/75 text-white font-medium">
                      {item.remarks}
                    </span>
                  )}
                </div>
                <div className="p-2">
                  <div className="text-xs font-medium text-content truncate" title={item.title}>
                    {item.title}
                  </div>
                  {(item.year || item.typeName) && (
                    <div className="text-xs text-faint truncate mt-0.5">
                      {[item.year, item.typeName].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {query.hasNextPage && (
            <div className="flex justify-center mt-5">
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? '加载中…' : `加载更多（已显示 ${allItems.length} 部）`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FilterRow({
  label,
  extra,
  children,
}: {
  label: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="py-2 first:pt-0 flex items-start gap-2">
      <span className="text-faint shrink-0 pt-0.5 select-none">{label}：</span>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 flex-1 min-w-0">
        {children}
        {extra}
      </div>
    </div>
  );
}

function FilterTag({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'px-2 py-0.5 rounded transition-colors whitespace-nowrap',
        active
          ? 'bg-accent text-on-accent font-medium'
          : 'text-muted hover:text-content hover:bg-hover'
      )}
    >
      {children}
    </button>
  );
}

/** Bangumi 每日放送：星期筛选，一次拉全量无分页 */
function BangumiView({ onPick }: { onPick: (title: string) => void }) {
  const [weekday, setWeekday] = useState<number | 'all'>('all');

  const query = useQuery({
    queryKey: ['bangumi-calendar'],
    queryFn: ({ signal }) => api.bangumiCalendar(signal),
  });

  let items: DoubanItem[] = [];
  if (query.data) {
    items = weekday === 'all'
      ? query.data.days.flatMap((d) => d.items)
      : (query.data.days.find((d) => d.weekday === weekday)?.items ?? []);
  }

  return (
    <section aria-label="新番放送推荐">
      <div className="flex flex-wrap gap-1.5 mb-4">
        <ChipButton active={weekday === 'all'} onClick={() => setWeekday('all')}>
          全部
        </ChipButton>
        {WEEKDAYS.map((name, i) => (
          <ChipButton key={name} active={weekday === i + 1} onClick={() => setWeekday(i + 1)}>
            {name}
          </ChipButton>
        ))}
      </div>

      {query.isError ? (
        <p className="text-center text-sm text-faint py-8">推荐内容加载失败，可稍后重试或在设置中关闭</p>
      ) : query.isLoading ? (
        <GridSkeleton />
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
          {items.map((item) => (
            <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
          ))}
        </div>
      )}
    </section>
  );
}

const HOT_LISTS = [
  { id: 'douban_movie_weekly', label: '电影周榜' },
  { id: 'douban_tv_chinese', label: '国产剧周榜' },
  { id: 'douban_tv_global', label: '海外剧周榜' },
  { id: 'douban_show_chinese', label: '国内综艺' },
  { id: 'douban_show_global', label: '海外综艺' },
  { id: 'baidu_teleplay', label: '百度热播剧' },
];

/** 影视热榜（60s API）：豆瓣五个周榜 + 百度热播剧，chips 切换 */
function HotListView({ onPick }: { onPick: (title: string) => void }) {
  const [listId, setListId] = useState(HOT_LISTS[0].id);

  const query = useQuery({
    queryKey: ['hot-list', listId],
    queryFn: ({ signal }) => api.hotList(listId, signal),
  });

  const items = query.data?.items ?? [];

  return (
    <section aria-label="影视榜单推荐">
      <div className="flex flex-wrap gap-1.5 mb-4">
        {HOT_LISTS.map((l) => (
          <ChipButton key={l.id} active={listId === l.id} onClick={() => setListId(l.id)}>
            {l.label}
          </ChipButton>
        ))}
      </div>

      {query.isError ? (
        <p className="text-center text-sm text-faint py-8">推荐内容加载失败，可稍后重试或在设置中关闭</p>
      ) : query.isLoading ? (
        <GridSkeleton />
      ) : (
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
          {items.map((item) => (
            <DoubanCard key={item.id} item={item} onClick={() => onPick(item.title)} />
          ))}
        </div>
      )}
    </section>
  );
}

function GridSkeleton() {
  const cols = useGridColumns(columnsForDiscoverWidth, 8);
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
      {Array.from({ length: cols * 2 }).map((_, i) => (
        <div key={i}>
          <div className="aspect-[2/3] rounded-lg bg-chip animate-pulse" />
          <div className="h-3 mt-2 rounded bg-chip animate-pulse" />
        </div>
      ))}
    </div>
  );
}

function ChipButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className={cn(
        'px-2.5 py-1 rounded-full text-xs transition-colors',
        active ? 'bg-accent text-on-accent' : 'bg-chip text-muted hover:text-content hover:bg-hover'
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function TypeButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className={cn('px-3.5 py-1.5 rounded-md text-sm transition-colors', active ? 'bg-accent text-on-accent' : 'text-muted hover:text-content')}
      onClick={onClick}
      aria-pressed={active}
    >
      {children}
    </button>
  );
}
