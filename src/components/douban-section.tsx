'use client';

import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import type { DoubanItem } from '@/lib/types';
import { DoubanCard } from './video-card';
import { ErrorState } from './states';

const CATEGORIES = [
  { label: '电影', value: '电影' },
  { label: '剧集', value: '电视剧' },
  { label: '动漫', value: '动漫' },
  { label: '综艺', value: '综艺' },
  { label: '纪录片', value: '纪录片' },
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

/** 首页推荐区：数据源由设置决定（豆瓣热门 / Bangumi 新番放送 / 影视热榜），二选一展示 */
export function RecommendSection({ onPick }: { onPick: (title: string) => void }) {
  const doubanEnabled = useAppStore((s) => s.doubanEnabled);
  const recommendSource = useAppStore((s) => s.recommendSource);

  if (!doubanEnabled) return null;
  if (recommendSource === 'bangumi') return <BangumiView onPick={onPick} />;
  if (recommendSource === 'hot-list') return <HotListView onPick={onPick} />;
  return <DoubanView onPick={onPick} />;
}

/**
 * 豆瓣多维片库筛选：大类 × 类型（支持单/多选）× 年代 × 地区 × 排序 × 评分区间 + 分页加载。
 */
function DoubanView({ onPick }: { onPick: (title: string) => void }) {
  const [category, setCategory] = useState('电影');
  const [genres, setGenres] = useState<string[]>([]);
  const [multiGenre, setMultiGenre] = useState(false);
  const [yearRange, setYearRange] = useState('');
  const [country, setCountry] = useState('');
  const [sort, setSort] = useState<'U' | 'T' | 'S' | 'R'>('U');
  const [scoreRange, setScoreRange] = useState('0,10');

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
    getNextPageParam: (lastPage, allPages) => (lastPage.hasMore ? allPages.length * 20 : undefined),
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

  const resetFilters = () => {
    setGenres([]);
    setYearRange('');
    setCountry('');
    setSort('U');
    setScoreRange('0,10');
  };

  return (
    <section aria-label="影视分类筛选">
      {/* 顶部大类切换 + 重置 */}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-1 bg-chip rounded-lg p-0.5">
          {CATEGORIES.map((c) => (
            <TypeButton key={c.value} active={category === c.value} onClick={() => setCategory(c.value)}>
              {c.label}
            </TypeButton>
          ))}
        </div>
        {hasFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="text-xs text-muted hover:text-accent transition-colors px-2 py-1"
          >
            重置筛选
          </button>
        )}
      </div>

      {/* 多维组合筛选面板 */}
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
                'ml-1 px-2 py-0.5 rounded border text-[11px] transition-colors shrink-0',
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
    </section>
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
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
      {Array.from({ length: 16 }).map((_, i) => (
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
