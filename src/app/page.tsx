'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Header } from '@/components/header';
import { RecommendSection } from '@/components/douban-section';
import { PortalHome } from '@/components/portal-home';
import { useTvMode } from '@/components/tv-shell';
import { getCurrentTvFocused } from '@/lib/tv-mode';
import { BRAND } from '@/lib/brand';
import { DetailModal } from '@/components/detail-modal';
import { AggregatedCard, aggregateResults } from '@/components/video-card';
import {
  useAppStore,
  resolveSource,
  isInDisabledSubscription,
  isSourceDisabled,
  isAdultSourceConfig,
} from '@/lib/store';
import { api } from '@/lib/client-api';
import { mergeRetriedSearch, settleSearch } from '@/lib/search-retry';
import type { SearchResponse, SearchResultItem, SourceSearchOutcome } from '@/lib/types';
import { SearchHistoryDropdown, useSearchHistory } from '@/components/search-history';
import { cn, validateSourceUrl } from '@/lib/utils';
import { isRelevant, normalizeTitle } from '@/lib/cms-parser';
import { isAdultContentItem } from '@/lib/adult-filter';
import { qualityKey } from '@/lib/quality';
import {
  groupMatchesStatus,
  groupMaxEpisodes,
  type SearchStatusFilter,
} from '@/lib/search-filters';
import type { QualityEntry } from '@/lib/types';

type SearchQualityFilter = 'all' | '4k' | '1080p' | '720p' | 'no-cam';
type SearchAdultFilter = 'include' | 'exclude' | 'only';
type AdultRegionFilter = 'all' | 'cn' | 'jpkr' | 'west' | 'onlyfans' | 'other';
type SearchSortMode = 'relevance' | 'sources' | 'year' | 'episodes';

const SEARCH_STATUS_OPTIONS: Array<{ value: SearchStatusFilter; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'completed', label: '已完结' },
  { value: 'ongoing', label: '连载中' },
];

const SEARCH_QUALITY_OPTIONS: Array<{ value: SearchQualityFilter; label: string }> = [
  { value: 'all', label: '全部画质' },
  { value: '4k', label: '4K' },
  { value: '1080p', label: '1080P+' },
  { value: '720p', label: '720P+' },
  { value: 'no-cam', label: '排除枪版' },
];

const SEARCH_ADULT_OPTIONS: Array<{ value: SearchAdultFilter; label: string }> = [
  { value: 'include', label: '包含' },
  { value: 'exclude', label: '不看' },
  { value: 'only', label: '只看成人源' },
];

const ADULT_REGION_OPTIONS: Array<{ value: AdultRegionFilter; label: string }> = [
  { value: 'all', label: '全部分区' },
  { value: 'cn', label: '国产' },
  { value: 'jpkr', label: '日韩' },
  { value: 'west', label: '欧美' },
  { value: 'onlyfans', label: 'OnlyFans' },
  { value: 'other', label: '其他' },
];

const SEARCH_SORT_OPTIONS: Array<{ value: SearchSortMode; label: string }> = [
  { value: 'relevance', label: '相关度' },
  { value: 'sources', label: '来源最多' },
  { value: 'year', label: '年份最新' },
  { value: 'episodes', label: '集数最多' },
];

const isAdultItem = isAdultContentItem;

const ADULT_ONLYFANS_RE = /onlyfans|only\s*fans|\bof\b|推特|twitter|福利姬|网黄|网红泄密|p站|pornhub|fansone|myclub/i;
const ADULT_JPKR_RE = /日本|日韩|韩国|韓國|东京|av女优|女优|有码|无码|有碼|無碼|中文字幕|里番|肉番|h动漫|fc2|jav|麻生|三上|波多|深田|桥本|河北|韩国主播|日系|和服|素人/i;
const ADULT_WEST_RE = /欧美|歐美|美国|英国|法国|德国|俄罗斯|洋妞|金发|黑人|白人|brazzers|bangbros|naughty|blacked|tushy|vixen|realitykings|western/i;
const ADULT_CN_RE = /国产|國產|中国|大陆|内地|中文|华语|台湾|香港|港台|麻豆|糖心|91|探花|天美|果冻|蜜桃|精东|星空传媒|大象传媒|皇家华人|兔子先生|网曝|黑料|国产主播|国产自拍|国产专区|国产传媒|抖阴|杏吧|中文自拍/i;

function classifyAdultRegion(item: SearchResultItem): Exclude<AdultRegionFilter, 'all'> {
  const hay = `${item.typeName || ''} ${item.area || ''} ${item.name || ''}`;
  if (ADULT_ONLYFANS_RE.test(hay)) return 'onlyfans';
  if (ADULT_JPKR_RE.test(hay)) return 'jpkr';
  if (ADULT_WEST_RE.test(hay)) return 'west';
  if (ADULT_CN_RE.test(hay)) return 'cn';
  return 'other';
}

function parseValidYear(raw?: string): number {
  if (!raw) return 0;
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : 0;
}

const SEARCH_CAM_RE = /(?:^|[^a-z])(tc|ts|cam|hdtc|hdts)(?:$|[^a-z])|枪版|抢先|尝鲜/i;

function groupMatchesQuality(
  items: SearchResultItem[],
  qualityMap: Record<string, QualityEntry>,
  filter: SearchQualityFilter
): boolean {
  if (filter === 'all') return true;
  if (filter === 'no-cam') {
    return items.some((item) => !SEARCH_CAM_RE.test(item.remarks || ''));
  }
  const minHeight = filter === '4k' ? 2160 : filter === '1080p' ? 1080 : 720;
  return items.some((item) => {
    const probed = qualityMap[qualityKey(item.sourceKey, item.vodId)]?.height;
    if (probed != null) return probed >= minHeight;
    const r = item.remarks || '';
    if (SEARCH_CAM_RE.test(r)) return false;
    if (minHeight >= 2160) return /4k|2160/i.test(r);
    if (minHeight >= 1080) return /4k|2160|1080|蓝光|原画/i.test(r);
    return /4k|2160|1080|720|蓝光|超清|原画|(?:^|[^a-z])(hd|bd)(?:$|[^a-z])/i.test(r);
  });
}
import { useToast } from '@/components/toast';
import { EmptyState, ErrorState } from '@/components/states';
import { Icon } from '@/components/icon';
import { SiteFooter } from '@/components/site-footer';

/**
 * 首页：搜索（URL ?s= 驱动，可后退/分享）+ 豆瓣推荐。
 * 搜索状态由 React Query 管理，失败源在结果区顶部以非阻塞方式展示。
 */
/** 搜索结果分批渲染的批大小：一次挂载上千张卡片会明显掉帧 */
const RESULT_PAGE_SIZE = 60;
/** 搜索超过这个时长仍未完成时，说明原因并提供停止入口 */
const SLOW_SEARCH_MS = 5000;

/** 按三档相关性排序（精确 > 相关 > 模糊） */
function sortByRelevance(items: SearchResultItem[], query: string): SearchResultItem[] {
  const exact = normalizeTitle(query);
  const rankOf = (name: string) => (normalizeTitle(name) === exact ? 0 : isRelevant(name, query) ? 1 : 2);
  return [...items].sort((a, b) => rankOf(a.name || '') - rankOf(b.name || ''));
}

export default function HomePage() {
  return (
    <Suspense>
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { toast } = useToast();
  const tvActive = useTvMode();
  const urlQuery = searchParams.get('s') || '';
  const urlTab = searchParams.get('tab') || '';
  const urlCat = searchParams.get('cat') || '';
  const urlCustomCatId = searchParams.get('customCat') || '';
  const doubanCategories = useAppStore((s) => s.doubanCategories);
  const activeCustomCategory = useMemo(
    () => (urlCustomCatId ? doubanCategories.find((c) => c.id === urlCustomCatId) : undefined),
    [urlCustomCatId, doubanCategories]
  );
  const isDiscoverTab = !urlQuery && urlTab === 'discover';
  const isPortalHome = !urlQuery && !isDiscoverTab;
  // 精确订阅所需字段（对齐 live 页的做法）：搜索流式期间逐源写健康度、
  // 打开设置抽屉/历史面板等无关 store 变化，都不应触发首页整树重渲染
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const selectedKeys = useAppStore((s) => s.selectedKeys);
  const adultSourcesEnabled = useAppStore((s) => s.adultSourcesEnabled);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const showAdultFilterBar = adultSourcesEnabled && !yellowFilter;
  const sourceHealth = useAppStore((s) => s.sourceHealth);
  const subscriptions = useAppStore((s) => s.subscriptions);
  const qualityMap = useAppStore((s) => s.qualityMap);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<SearchStatusFilter>('all');
  const [qualityFilter, setQualityFilter] = useState<SearchQualityFilter>('all');
  const [adultFilter, setAdultFilter] = useState<SearchAdultFilter>('exclude');
  const [adultRegion, setAdultRegion] = useState<AdultRegionFilter>('all');
  const [sortMode, setSortMode] = useState<SearchSortMode>('relevance');
  const [includeFuzzy, setIncludeFuzzy] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [input, setInput] = useState(urlQuery);
  const [detailItem, setDetailItem] = useState<SearchResultItem | null>(null);
  /** 流式搜索中已结算的源（data 就绪前用于增量渲染） */
  const [streamedOutcomes, setStreamedOutcomes] = useState<SourceSearchOutcome[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  // URL 驱动搜索：?s= 变化时回填输入框
  useEffect(() => {
    if (urlQuery) setInput(urlQuery);
  }, [urlQuery]);

  // 源名回显：失败/停用提示里显示友好名称而非裸 key
  const sourceName = (key: string) =>
    customAPIs.find((a) => a.key === key)?.name ??
    envSources.find((a) => a.key === key)?.name ??
    key;

  /**
   * 本次搜索「配置层面」实际参与的源：去重复、校验 URL、排除停用订阅。
   * 刻意不按 sourceHealth 过滤——健康度会在流式搜索中被 onSource 实时改写，
   * 若把它放进 queryKey / 分母，会出现 5/4 的进度、结果区被 NoSourceGuide 顶掉，
   * 甚至触发 React Query 在搜索中途 refetch。健康度只在 queryFn 发起时取一次快照。
   */
  const querySources = useMemo(() => {
    const seenKeys = new Set<string>();
    const seenUrls = new Set<string>();
    return selectedKeys
      .map((key) => resolveSource({ customAPIs, envSources }, key))
      .filter((s): s is NonNullable<typeof s> => {
        if (!s || !validateSourceUrl(s.url) || seenKeys.has(s.key)) return false;
        const normUrl = s.url.trim().toLowerCase().replace(/\/+$/, '');
        if (seenUrls.has(normUrl)) return false;
        seenKeys.add(s.key);
        seenUrls.add(normUrl);
        return true;
      })
      // 所属订阅被整体停用的源同样跳过（无损：各源勾选状态保留，重新启用即恢复）
      .filter((s) => !isInDisabledSubscription({ subscriptions }, s.key))
      // 关闭成人源或开启成人内容过滤时，跳过纯成人站点参与搜索（含伦理分类的常规站仍正常搜索，只过滤成人条目）
      .filter((s) => (adultSourcesEnabled && !yellowFilter) || !isAdultSourceConfig(s));
  }, [customAPIs, envSources, selectedKeys, subscriptions, adultSourcesEnabled, yellowFilter]);
  // 源地址 / 订阅启停 / 勾选集合变化时缓存必须失效；健康度变化不进 key。
  const querySourceSignature = useMemo(
    () => querySources.map((s) => `${s.key}:${s.url}`).join('|'),
    [querySources]
  );
  const disabledSources = useMemo(
    () => selectedKeys.filter((key) => isSourceDisabled({ sourceHealth }, key)),
    [selectedKeys, sourceHealth]
  );
  // 来自已关闭订阅的源：勾选状态还在，但本次搜索用不到，必须明确告知
  const offSubscriptionSources = useMemo(
    () =>
      selectedKeys.filter(
        (key) => !isSourceDisabled({ sourceHealth }, key) && isInDisabledSubscription({ subscriptions }, key)
      ),
    [selectedKeys, sourceHealth, subscriptions]
  );

  const searchAdultFilter = !adultSourcesEnabled || yellowFilter;

  // 逐源结算即更新：滚动健康度。临时停用只在页面汇总里显示，逐条弹提示会遮住搜索框
  const recordOutcome = (outcome: SourceSearchOutcome) => {
    for (const ev of useAppStore.getState().recordSourceHealth([outcome])) {
      if (ev.permanent) toast(`「${sourceName(ev.key)}」多次失败，已停止参与搜索，可在设置中恢复`, 'warning');
    }
  };

  const queryClient = useQueryClient();
  const searchKey = ['search', urlQuery, querySourceSignature, searchAdultFilter];
  /** 本次搜索实际发出的源（停用中的已剔除） */
  const requestedKeysRef = useRef<string[]>([]);
  const tvActiveRef = useRef(tvActive);
  tvActiveRef.current = tvActive;
  const searchQuery = useQuery({
    queryKey: searchKey,
    // 与 runSearch 的截断规则保持一致：顶栏搜索 / 手动构造长链接不会绕过上限
    queryFn: async ({ signal }) => {
      setStreamedOutcomes([]);
      // 健康度取「请求发起时」的快照：后续 onSource 改写不会改 queryKey，
      // 也不会让分母/空状态在搜索半途缩水。
      const sources = querySources.filter(
        (s) => !isSourceDisabled({ sourceHealth: useAppStore.getState().sourceHealth }, s.key)
      );
      requestedKeysRef.current = sources.map((s) => s.key);
      if (sources.length === 0) return { list: [], failures: [] };

      // TV 遥控模式下节流流式刷新：首屏命中立即渲染，此后当遥控焦点已进入结果卡片区或已打开详情弹窗时
      // 暂缓中间重排，避免 120+ 源逐个返回导致卡片不断跳动、遥控焦点丢失。
      let tvBuffer: SourceSearchOutcome[] = [];
      let tvHasRenderedHits = false;
      let tvFlushTimer: ReturnType<typeof setTimeout> | null = null;
      const flushTvBuffer = () => {
        if (tvFlushTimer) {
          clearTimeout(tvFlushTimer);
          tvFlushTimer = null;
        }
        if (tvBuffer.length === 0) return;
        const batch = tvBuffer;
        tvBuffer = [];
        setStreamedOutcomes((prev) => [...prev, ...batch]);
      };
      const isTvUserBrowsingResults = () => {
        if (typeof document === 'undefined') return false;
        if (document.querySelector('[role="dialog"]')) return true;
        const focused = getCurrentTvFocused();
        const grid = document.querySelector('[data-tv-results-grid="1"]');
        return Boolean(focused && grid && grid.contains(focused));
      };

      try {
        return await api.search(urlQuery.slice(0, 100), sources, searchAdultFilter, {
          signal,
          // 结果边搜边渲染
          onSource: (outcome) => {
            recordOutcome(outcome);
            if (!tvActiveRef.current) {
              setStreamedOutcomes((prev) => [...prev, outcome]);
              return;
            }
            tvBuffer.push(outcome);
            // 首批有结果时立即出图，让电视用户不用干等
            if (!tvHasRenderedHits && outcome.list.length > 0) {
              tvHasRenderedHits = true;
              flushTvBuffer();
              return;
            }
            if (!tvFlushTimer) {
              tvFlushTimer = setTimeout(() => {
                tvFlushTimer = null;
                if (tvHasRenderedHits && isTvUserBrowsingResults()) {
                  return;
                }
                flushTvBuffer();
              }, 2500);
            }
          },
        });
      } finally {
        flushTvBuffer();
      }
    },
    enabled: Boolean(urlQuery) && querySources.length > 0,
    // 5 分钟内从播放页返回时直接使用缓存，不重新搜索（服务端另有 60s 结果缓存兜底）
    staleTime: 300_000,
  });

  // 最近搜索改为搜索框下拉（聚焦展开、按输入过滤），不再常驻首屏
  const searchHistory = useSearchHistory(input);

  const runSearch = (q: string) => {
    const query = q.trim().slice(0, 100);
    if (!query) {
      toast('请输入搜索内容', 'info');
      inputRef.current?.focus();
      return;
    }
    if (querySources.length === 0) {
      toast('请先在设置中添加并勾选点播源', 'warning');
      return;
    }
    router.push(`/?s=${encodeURIComponent(query)}`, { scroll: false });
    searchHistory.record(query);
  };

  const pickHistory = (text: string) => {
    setInput(text);
    searchHistory.close();
    runSearch(text);
  };

  const isSearching = Boolean(urlQuery) && searchQuery.isFetching && !searchQuery.data;

  const [slowSearch, setSlowSearch] = useState(false);
  useEffect(() => {
    setSlowSearch(false);
    if (!isSearching) return;
    const t = window.setTimeout(() => setSlowSearch(true), SLOW_SEARCH_MS);
    return () => window.clearTimeout(t);
  }, [isSearching, urlQuery]);

  /** 停止等待：保留已返回的结果，剩余的源计入失败，之后可以单独重试 */
  const stopWaiting = async () => {
    const settled = settleSearch(streamedOutcomes, requestedKeysRef.current, '已停止等待');
    await queryClient.cancelQueries({ queryKey: searchKey });
    queryClient.setQueryData<SearchResponse>(searchKey, {
      ...settled,
      list: sortByRelevance(settled.list, urlQuery),
    });
  };

  const [retrying, setRetrying] = useState(false);
  const retryFailedSources = async () => {
    const keys = failures.map((f) => f.sourceKey);
    const sources = querySources.filter((s) => keys.includes(s.key));
    if (sources.length === 0 || retrying) return;
    setRetrying(true);
    try {
      const res = await api.search(urlQuery.slice(0, 100), sources, searchAdultFilter, {
        // 手动重试只记成功：不因用户多点几次就把源停用
        onSource: (outcome) => outcome.ok && recordOutcome(outcome),
      });
      queryClient.setQueryData<SearchResponse>(searchKey, (prev) => {
        if (!prev) return prev;
        const merged = mergeRetriedSearch(prev, res, keys);
        return { ...merged, list: sortByRelevance(merged.list, urlQuery) };
      });
      const recovered = sources.length - res.failures.length;
      toast(recovered > 0 ? `${recovered} 个源已恢复` : '这些源仍然没有响应', recovered > 0 ? 'success' : 'warning');
    } catch (err) {
      toast(err instanceof Error ? err.message : '重试失败', 'error');
    } finally {
      setRetrying(false);
    }
  };
  // 聚合数据未就绪时，用已结算源的结果增量渲染，并实时按三档相关性排序（精确 > 相关 > 模糊）
  const streamedList = useMemo(() => {
    const items = streamedOutcomes.flatMap((o) => o.list);
    if (!urlQuery || items.length <= 1) return items;
    return sortByRelevance(items, urlQuery);
  }, [streamedOutcomes, urlQuery]);
  const list = useMemo(
    () => searchQuery.data?.list ?? (isSearching ? streamedList : []),
    [searchQuery.data, isSearching, streamedList]
  );
  const failures =
    searchQuery.data?.failures ??
    streamedOutcomes
      .filter((o) => !o.ok)
      .map((o) => ({ sourceKey: o.sourceKey, error: o.error || '请求失败', timedOut: o.timedOut }));
  // 跨源同名聚合：同名影片合并为一张卡片，展开后可选择具体来源
  const groups = useMemo(() => aggregateResults(list), [list]);

  // 分离「片名命中关键词」与「源站兜底/无关模糊返回」：默认只展示与查询相关影片，
  // 避免采集站搜索降级返回最新入库列表时污染年份计数与筛选标签（如搜新片出现上百条无关 2026 条目）
  const { relevantGroups, fuzzyGroups } = useMemo(() => {
    const q = urlQuery.trim();
    if (!q) return { relevantGroups: groups, fuzzyGroups: [] as typeof groups };
    const rel: typeof groups = [];
    const fuz: typeof groups = [];
    for (const g of groups) {
      if (isRelevant(g.name, q)) rel.push(g);
      else fuz.push(g);
    }
    return { relevantGroups: rel, fuzzyGroups: fuz };
  }, [groups, urlQuery]);

  const scopedGroups = useMemo(
    () => (includeFuzzy ? groups : relevantGroups),
    [includeFuzzy, groups, relevantGroups]
  );

  // 先按成人源筛选 + 成人五分区过滤出当前可见分组，再据此动态生成「类型 / 年代 / 地区」筛选标签
  const adultFilteredGroups = useMemo(() => {
    const out: typeof scopedGroups = [];
    for (const g of scopedGroups) {
      let items = g.items;
      if (adultFilter === 'exclude') {
        items = items.filter((i) => !isAdultItem(i));
      } else if (adultFilter === 'only') {
        items = items.filter(isAdultItem);
      }
      if (adultFilter !== 'exclude' && adultRegion !== 'all') {
        items = items.filter((i) => isAdultItem(i) && classifyAdultRegion(i) === adultRegion);
      }
      if (items.length === 0) continue;
      out.push(items.length === g.items.length ? g : { ...g, items });
    }
    return out;
  }, [scopedGroups, adultFilter, adultRegion]);

  // 动态提取当前可见结果中的类型、年份、地区、来源选项
  const { availableTypes, availableYears, availableAreas, availableSources } = useMemo(() => {
    const typeCounts = new Map<string, number>();
    const yearCounts = new Map<string, number>();
    const areaCounts = new Map<string, number>();
    const sourceCounts = new Map<string, { name: string; count: number }>();
    for (const g of adultFilteredGroups) {
      const typeName = g.items[0]?.typeName || g.typeName;
      if (typeName) typeCounts.set(typeName, (typeCounts.get(typeName) ?? 0) + 1);
      const y = parseValidYear(g.year);
      if (y) yearCounts.set(String(y), (yearCounts.get(String(y)) ?? 0) + 1);
      const areas = new Set(
        g.items
          .map((i) => i.area?.trim())
          .filter((a): a is string => Boolean(a && a !== '0'))
      );
      for (const a of areas) areaCounts.set(a, (areaCounts.get(a) ?? 0) + 1);
      const seenSources = new Set<string>();
      for (const item of g.items) {
        if (!item.sourceKey || seenSources.has(item.sourceKey)) continue;
        seenSources.add(item.sourceKey);
        const prev = sourceCounts.get(item.sourceKey);
        sourceCounts.set(item.sourceKey, {
          name: item.sourceName || prev?.name || item.sourceKey,
          count: (prev?.count ?? 0) + 1,
        });
      }
    }
    return {
      availableTypes: [...typeCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 18)
        .map(([name, count]) => ({ name, count })),
      availableYears: [...yearCounts.entries()]
        .sort((a, b) => Number(b[0]) - Number(a[0]))
        .slice(0, 16)
        .map(([year, count]) => ({ year, count })),
      availableAreas: [...areaCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 14)
        .map(([area, count]) => ({ area, count })),
      availableSources: [...sourceCounts.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 18)
        .map(([key, info]) => ({ key, name: info.name, count: info.count })),
    };
  }, [adultFilteredGroups]);

  // 开启成人内容过滤或关闭成人源开关时，重置并保持成人源子筛选为「不看」
  useEffect(() => {
    if (!showAdultFilterBar) {
      setAdultFilter('exclude');
      setAdultRegion('all');
    }
  }, [showAdultFilterBar]);

  useEffect(() => {
    if (adultFilter === 'exclude') setAdultRegion('all');
  }, [adultFilter]);

  const filteredGroups = useMemo(() => {
    const out: typeof groups = [];
    for (const group of adultFilteredGroups) {
      const scopedItems =
        sourceFilter === 'all'
          ? group.items
          : group.items.filter((i) => i.sourceKey === sourceFilter);
      if (scopedItems.length === 0) continue;
      const groupTypeName = scopedItems[0]?.typeName || group.typeName;
      if (typeFilter !== 'all' && groupTypeName !== typeFilter) continue;
      if (yearFilter !== 'all' && String(parseValidYear(group.year)) !== yearFilter) continue;
      if (areaFilter !== 'all' && !scopedItems.some((i) => i.area?.trim() === areaFilter)) continue;
      if (!groupMatchesStatus(scopedItems, statusFilter)) continue;
      if (!groupMatchesQuality(scopedItems, qualityMap, qualityFilter)) continue;
      out.push(scopedItems.length === group.items.length ? group : { ...group, items: scopedItems });
    }
    if (sortMode === 'sources') {
      return [...out].sort((a, b) => b.items.length - a.items.length);
    }
    if (sortMode === 'year') {
      return [...out].sort((a, b) => parseValidYear(b.year) - parseValidYear(a.year));
    }
    if (sortMode === 'episodes') {
      return [...out].sort((a, b) => groupMaxEpisodes(b.items) - groupMaxEpisodes(a.items));
    }
    return out;
  }, [
    adultFilteredGroups,
    typeFilter,
    yearFilter,
    areaFilter,
    sourceFilter,
    statusFilter,
    qualityMap,
    qualityFilter,
    sortMode,
  ]);

  const hasSecondaryFilters =
    typeFilter !== 'all' ||
    yearFilter !== 'all' ||
    areaFilter !== 'all' ||
    sourceFilter !== 'all' ||
    statusFilter !== 'all' ||
    qualityFilter !== 'all' ||
    (showAdultFilterBar && (adultFilter !== 'exclude' || adultRegion !== 'all')) ||
    sortMode !== 'relevance';

  const resetSecondaryFilters = () => {
    setTypeFilter('all');
    setYearFilter('all');
    setAreaFilter('all');
    setSourceFilter('all');
    setStatusFilter('all');
    setQualityFilter('all');
    setAdultFilter('exclude');
    setAdultRegion('all');
    setSortMode('relevance');
  };

  const clearSearchToDiscover = () => {
    setInput('');
    searchHistory.close();
    resetSecondaryFilters();
    router.push('/?tab=discover', { scroll: false });
  };

  // 搜索词变化时重置所有二次筛选与模糊展示开关
  useEffect(() => {
    setTypeFilter('all');
    setYearFilter('all');
    setAreaFilter('all');
    setSourceFilter('all');
    setStatusFilter('all');
    setQualityFilter('all');
    setAdultFilter('exclude');
    setAdultRegion('all');
    setSortMode('relevance');
    setIncludeFuzzy(false);
  }, [urlQuery]);

  // 分批渲染：新一次搜索或筛选变化时重置回首批
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const visibleGroups = useMemo(() => filteredGroups.slice(0, visibleCount), [filteredGroups, visibleCount]);
  useEffect(() => setVisibleCount(RESULT_PAGE_SIZE), [filteredGroups]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header showSearch={isPortalHome} />

      <main
        className={cn(
          'relative flex-1 w-full',
          isPortalHome ? 'max-w-none px-0 py-0' : 'max-w-6xl mx-auto px-4 py-5'
        )}
      >
        {/* 搜索区：桌面端门户首页由顶栏承载搜索，TV 模式使用遥控搜索弹窗，隐藏原始输入框 */}
        {!tvActive && (
        <section
          className={cn(
            'flex flex-col items-center',
            isPortalHome ? 'sm:hidden px-4 pt-3 pb-1' : 'mb-6'
          )}
        >
          <h1 className="sr-only">{BRAND.fullTitle} 聚合影视</h1>
          {/* 定位容器比胶囊宽一圈：浮层按它的宽度对齐，接缝处不会与胶囊边框错位 1px */}
          <div ref={searchHistory.containerRef} className="relative w-full max-w-2xl">
            <form
              className="w-full"
              onSubmit={(e) => {
                e.preventDefault();
                runSearch(input);
              }}
            >
              {/* 输入框与搜索按钮合并为一个胶囊：内部无边框，焦点态由容器统一表达；
                  下拉展开时改为「上圆下直」并隐去底边，与下方浮层拼成同一个面板 */}
              <div
                className={cn(
                  // 12px 圆角矩形（非胶囊）：收起态与展开态共用同一组上圆角，
                  // 展开时输入框这部分形状完全不发生变化，上下圆角也与下拉保持一致；
                  // 右侧与上下不留内边距，由搜索按钮拉伸填满、与搜索框边缘贴合
                  'flex items-stretch min-h-12 pl-4 border',
                  'transition-[background-color,border-color,border-radius] duration-200',
                  searchHistory.visible
                    ? // 展开时：外框（含上圆角）沿用输入框的聚焦样式不变，只把底边改为内部分隔线，
                      // 使输入区在展开状态下仍是边界清晰的独立输入框，而非与列表糊成一片
                      'rounded-t-xl rounded-b-none border-accent border-b-line bg-surface-raised focus-within:ring-1 focus-within:ring-accent/40'
                    : 'rounded-xl border-line bg-chip focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/40'
                )}
              >
                <input
                  ref={inputRef}
                  className="flex-1 min-w-0 pr-2 bg-transparent text-sm text-content placeholder:text-faint focus:outline-none"
                  placeholder="输入影片名称..."
                  value={input}
                  maxLength={100}
                  onChange={(e) => {
                    setInput(e.target.value);
                    searchHistory.resetActive();
                  }}
                  onFocus={searchHistory.onFocus}
                  onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                  role="combobox"
                  aria-label="搜索影片"
                  aria-expanded={searchHistory.visible}
                  aria-controls="home-search-history"
                  aria-autocomplete="list"
                  aria-activedescendant={
                    searchHistory.visible && searchHistory.activeIndex >= 0
                      ? `home-search-history-${searchHistory.activeIndex}`
                      : undefined
                  }
                />
                {input && (
                  <button
                    type="button"
                    className="tap shrink-0 self-center inline-flex items-center justify-center p-1.5 rounded-full text-faint hover:text-content hover:bg-hover transition-colors"
                    onClick={() => {
                      if (urlQuery) {
                        clearSearchToDiscover();
                      } else {
                        setInput('');
                        searchHistory.resetActive();
                        inputRef.current?.focus();
                      }
                    }}
                    title={urlQuery ? '清空搜索并返回初始分类' : '清空输入'}
                    aria-label="清空"
                  >
                    <Icon name="close" className="w-4 h-4" />
                  </button>
                )}
                {/* 主操作按钮：贴合搜索框右端——右侧圆角跟随容器、左侧直角，展开时右下角
                    跟着容器一起改直角；按压改用亮度反馈（缩放会让贴合边缘露出缝隙） */}
                <button
                  type="submit"
                  className={cn(
                    'btn-primary shrink-0 px-4 font-medium transition-[background-color,filter] active:brightness-90',
                    '!rounded-l-none',
                    searchHistory.visible ? '!rounded-tr-xl !rounded-br-none' : '!rounded-r-xl'
                  )}
                >
                  <Icon name="search" className="w-4 h-4" />
                  搜索
                </button>
              </div>
            </form>

            {/* 最近搜索：与输入框无缝拼接；浮层不占文档流，出现/消失不会顶动下方内容 */}
            {searchHistory.visible && (
              <SearchHistoryDropdown
                id="home-search-history"
                matches={searchHistory.matches}
                activeIndex={searchHistory.activeIndex}
                onPick={pickHistory}
                onRemove={searchHistory.remove}
                onClearAll={searchHistory.clearAll}
              />
            )}
          </div>
        </section>
        )}

        {/* 搜索结果 */}
        {urlQuery && (
          <section aria-label="搜索结果" className="mb-10">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="text-sm text-muted">
                “<span className="text-content">{urlQuery}</span>” 的搜索结果
                {isSearching ? (
                  <span className="text-faint">
                    （已就绪 {streamedOutcomes.length}/{requestedKeysRef.current.length || querySources.length} 个源…）
                  </span>
                ) : (
                  searchQuery.data && (
                    <span className="text-faint">
                      （{scopedGroups.length} 部{includeFuzzy ? '结果' : '精确匹配'}
                      {!includeFuzzy && fuzzyGroups.length > 0 && ` · 已折叠 ${fuzzyGroups.length} 部模糊/兜底条目`}
                      {failures.length > 0 && `，${failures.length} 个源失败`}）
                    </span>
                  )
                )}
              </h2>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {tvActive && (
                  <button
                    type="button"
                    data-tv-focus="1"
                    onClick={() => window.dispatchEvent(new CustomEvent('lumina:open-tv-search', { detail: { scope: 'vod' } }))}
                    className="px-4 py-2 rounded-xl bg-accent text-on-accent text-sm font-semibold"
                  >
                    遥控重新搜片
                  </button>
                )}
                {!tvActive && fuzzyGroups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIncludeFuzzy((v) => !v)}
                    className={cn(
                      'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs transition-colors',
                      includeFuzzy
                        ? 'bg-accent/15 border-accent/50 text-accent font-medium'
                        : 'border-line bg-chip text-muted hover:text-content hover:border-accent/40'
                    )}
                    title="部分采集站在无精准结果时会返回站内最新列表；默认仅展示片名命中关键词的影片"
                  >
                    {includeFuzzy ? '仅看精确匹配' : `显示模糊结果 (+${fuzzyGroups.length})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearSearchToDiscover}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line bg-chip text-xs text-muted hover:text-accent hover:border-accent/50 transition-colors"
                >
                  <Icon name="close" className="w-3.5 h-3.5" />
                  清空搜索 · 返回分类
                </button>
              </div>
            </div>

            {isSearching && slowSearch && (
              <div
                role="status"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-chip px-3 py-2 text-sm text-muted"
              >
                <span>
                  片源响应较慢，还在等 {Math.max(0, requestedKeysRef.current.length - streamedOutcomes.length)} 个源
                  {streamedOutcomes.some((o) => o.list.length > 0) && '，已返回的结果可以直接点开'}
                </span>
                <button type="button" data-tv-focus="1" onClick={() => void stopWaiting()} className="btn-ghost btn-sm">
                  停止等待
                </button>
              </div>
            )}

            {!tvActive && failures.length > 0 && (
              <div className="mb-3 text-xs bg-chip rounded-lg px-3 py-2 flex items-start justify-between gap-3">
                {/* 失败的源可能有几十个，名单默认收起，不把搜索结果挤出首屏 */}
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer py-1 text-muted">
                    {failures.length} 个源{isSearching ? '暂时没有返回结果' : '请求失败'}
                  </summary>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    {failures.map((f) => (
                      <span key={f.sourceKey} className={f.timedOut ? 'text-warning' : 'text-faint'} title={f.error}>
                        {sourceName(f.sourceKey)}
                        {f.timedOut ? ' 超时' : ''}
                      </span>
                    ))}
                  </div>
                </details>
                {!isSearching && (
                  <button
                    type="button"
                    onClick={() => void retryFailedSources()}
                    disabled={retrying}
                    className="btn-ghost btn-sm shrink-0"
                  >
                    {retrying ? '正在重试…' : `重试失败源（${failures.length}）`}
                  </button>
                )}
              </div>
            )}

            {!tvActive && disabledSources.length > 0 && (
              <details className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                <summary className="cursor-pointer py-1 text-muted">
                  {disabledSources.length} 个源因连续超时或失败，暂不参与搜索
                </summary>
                <p className="mt-1">临时停用的到期自动恢复，长期停用的需在设置中手动恢复：</p>
                <p className="mt-1">{disabledSources.map((key) => sourceName(key)).join('、')}</p>
              </details>
            )}

            {!tvActive && offSubscriptionSources.length > 0 && (
              <div className="mb-3 text-xs text-faint bg-chip rounded-lg px-3 py-2">
                {offSubscriptionSources.length} 个源所属的订阅已停用，未参与本次搜索（在设置 → 数据源订阅中可重新启用）：
                {offSubscriptionSources.map((key) => sourceName(key)).join('、')}
              </div>
            )}

            {querySources.length === 0 ? (
              <NoSourceGuide hasSources={customAPIs.length > 0 || envSources.length > 0} />
            ) : scopedGroups.length > 0 ? (
              <>
                {/* 二次多维过滤面板（TV 模式隐藏复杂多排小标签，直接展示大搜索卡片） */}
                {!tvActive && (
                <button
                  type="button"
                  onClick={() => setFiltersOpen((v) => !v)}
                  aria-expanded={filtersOpen}
                  aria-controls="search-filters"
                  className={cn('tap sm:hidden btn-ghost w-full mb-3', hasSecondaryFilters && '!text-accent')}
                >
                  <Icon name="filter" className="w-4 h-4" />
                  {filtersOpen ? '收起筛选' : hasSecondaryFilters ? '筛选（已启用）' : '筛选与排序'}
                </button>
                )}
                {!tvActive && (
                <div
                  id="search-filters"
                  className={cn(
                    'bg-surface/60 border border-line rounded-xl px-3.5 py-3 mb-4 space-y-2.5 text-xs',
                    !filtersOpen && 'max-sm:hidden'
                  )}
                >
                  {availableTypes.length > 1 && (
                    <div className="flex items-start gap-2">
                      <span className="text-faint shrink-0 pt-1 w-11">类型:</span>
                      <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => setTypeFilter('all')}
                          className={cn(
                            'tap px-2.5 py-1 rounded-md transition-colors',
                            typeFilter === 'all'
                              ? 'bg-accent text-on-accent font-medium'
                              : 'text-muted hover:text-content hover:bg-hover'
                          )}
                        >
                          全部
                        </button>
                        {availableTypes.map((t) => (
                          <button
                            key={t.name}
                            type="button"
                            onClick={() => setTypeFilter(t.name)}
                            className={cn(
                              'tap px-2.5 py-1 rounded-md transition-colors',
                              typeFilter === t.name
                                ? 'bg-accent text-on-accent font-medium'
                                : 'text-muted hover:text-content hover:bg-hover'
                            )}
                          >
                            {t.name} ({t.count})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {availableYears.length > 1 && (
                    <div className="flex items-start gap-2 border-t border-line/60 pt-2">
                      <span className="text-faint shrink-0 pt-1 w-11">年代:</span>
                      <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => setYearFilter('all')}
                          className={cn(
                            'tap px-2.5 py-1 rounded-md transition-colors',
                            yearFilter === 'all'
                              ? 'bg-accent text-on-accent font-medium'
                              : 'text-muted hover:text-content hover:bg-hover'
                          )}
                        >
                          全部
                        </button>
                        {availableYears.map((y) => (
                          <button
                            key={y.year}
                            type="button"
                            onClick={() => setYearFilter(y.year)}
                            className={cn(
                              'tap px-2.5 py-1 rounded-md transition-colors',
                              yearFilter === y.year
                                ? 'bg-accent text-on-accent font-medium'
                                : 'text-muted hover:text-content hover:bg-hover'
                            )}
                          >
                            {y.year} ({y.count})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {availableAreas.length > 1 && (
                    <div className="flex items-start gap-2 border-t border-line/60 pt-2">
                      <span className="text-faint shrink-0 pt-1 w-11">地区:</span>
                      <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => setAreaFilter('all')}
                          className={cn(
                            'tap px-2.5 py-1 rounded-md transition-colors',
                            areaFilter === 'all'
                              ? 'bg-accent text-on-accent font-medium'
                              : 'text-muted hover:text-content hover:bg-hover'
                          )}
                        >
                          全部
                        </button>
                        {availableAreas.map((a) => (
                          <button
                            key={a.area}
                            type="button"
                            onClick={() => setAreaFilter(a.area)}
                            className={cn(
                              'tap px-2.5 py-1 rounded-md transition-colors',
                              areaFilter === a.area
                                ? 'bg-accent text-on-accent font-medium'
                                : 'text-muted hover:text-content hover:bg-hover'
                            )}
                          >
                            {a.area} ({a.count})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {availableSources.length > 1 && (
                    <div className="flex items-start gap-2 border-t border-line/60 pt-2">
                      <span className="text-faint shrink-0 pt-1 w-11">来源:</span>
                      <div className="flex flex-wrap items-center gap-1 flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => setSourceFilter('all')}
                          className={cn(
                            'tap px-2.5 py-1 rounded-md transition-colors',
                            sourceFilter === 'all'
                              ? 'bg-accent text-on-accent font-medium'
                              : 'text-muted hover:text-content hover:bg-hover'
                          )}
                        >
                          全部
                        </button>
                        {availableSources.map((s) => (
                          <button
                            key={s.key}
                            type="button"
                            onClick={() => setSourceFilter(s.key)}
                            className={cn(
                              'tap px-2.5 py-1 rounded-md transition-colors',
                              sourceFilter === s.key
                                ? 'bg-accent text-on-accent font-medium'
                                : 'text-muted hover:text-content hover:bg-hover'
                            )}
                          >
                            {s.name} ({s.count})
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-faint shrink-0 w-11">状态:</span>
                      {SEARCH_STATUS_OPTIONS.map((opt) => {
                        const count =
                          opt.value === 'all'
                            ? adultFilteredGroups.length
                            : adultFilteredGroups.filter((g) => groupMatchesStatus(g.items, opt.value)).length;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setStatusFilter(opt.value)}
                            className={cn(
                              'tap px-2.5 py-1 rounded-md transition-colors',
                              statusFilter === opt.value
                                ? 'bg-accent text-on-accent font-medium'
                                : 'text-muted hover:text-content hover:bg-hover'
                            )}
                          >
                            {opt.label} ({count})
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-faint shrink-0 w-11">画质:</span>
                      {SEARCH_QUALITY_OPTIONS.map((opt) => {
                        const count =
                          opt.value === 'all'
                            ? scopedGroups.length
                            : scopedGroups.filter((g) => groupMatchesQuality(g.items, qualityMap, opt.value)).length;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setQualityFilter(opt.value)}
                            className={cn(
                              'tap px-2.5 py-1 rounded-md transition-colors',
                              qualityFilter === opt.value
                                ? 'bg-accent text-on-accent font-medium'
                                : 'text-muted hover:text-content hover:bg-hover'
                            )}
                          >
                            {opt.label} ({count})
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-faint shrink-0 mr-1">排序:</span>
                      {SEARCH_SORT_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setSortMode(opt.value)}
                          className={cn(
                            'tap px-2.5 py-1 rounded-md transition-colors',
                            sortMode === opt.value
                              ? 'bg-accent text-on-accent font-medium'
                              : 'text-muted hover:text-content hover:bg-hover'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                      {hasSecondaryFilters && (
                        <button
                          type="button"
                          onClick={resetSecondaryFilters}
                          className="ml-1 px-2 py-1 text-muted hover:text-accent transition-colors"
                        >
                          重置
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 成人源过滤行 + 成人五分区（国产 / 日韩 / 欧美 / OnlyFans / 其他）：仅在开启「成人源」且关闭「成人内容过滤」时显示 */}
                  {showAdultFilterBar && (
                    <div className="space-y-2 border-t border-line/60 pt-2">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-faint shrink-0 w-11">成人源:</span>
                        {SEARCH_ADULT_OPTIONS.map((opt) => {
                          const count =
                            opt.value === 'include'
                              ? scopedGroups.length
                              : opt.value === 'exclude'
                                ? scopedGroups.filter((g) => !g.items.every(isAdultItem)).length
                                : scopedGroups.filter((g) => g.items.some(isAdultItem)).length;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setAdultFilter(opt.value)}
                              className={cn(
                                'tap px-2.5 py-1 rounded-md transition-colors',
                                adultFilter === opt.value
                                  ? 'bg-pink-500/20 text-pink-400 border border-pink-500/30 font-medium'
                                  : 'text-muted hover:text-content hover:bg-hover'
                              )}
                            >
                              {opt.label} ({count})
                            </button>
                          );
                        })}
                      </div>

                      {adultFilter !== 'exclude' && scopedGroups.some((g) => g.items.some(isAdultItem)) && (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-faint shrink-0 w-11">分区:</span>
                          {ADULT_REGION_OPTIONS.map((opt) => {
                            const count =
                              opt.value === 'all'
                                ? scopedGroups.filter((g) => g.items.some(isAdultItem)).length
                                : scopedGroups.filter((g) =>
                                    g.items.some((i) => isAdultItem(i) && classifyAdultRegion(i) === opt.value)
                                  ).length;
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => setAdultRegion(opt.value)}
                                className={cn(
                                  'tap px-2.5 py-1 rounded-md transition-colors',
                                  adultRegion === opt.value
                                    ? 'bg-pink-500/20 text-pink-400 border border-pink-500/30 font-medium'
                                    : 'text-muted hover:text-content hover:bg-hover'
                                )}
                              >
                                {opt.label} ({count})
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                )}

                {visibleGroups.length === 0 ? (
                  <EmptyState
                    icon="search"
                    title="当前筛选条件下暂无匹配影片"
                    description="可点击右上角「重置」放宽筛选条件"
                    className="!py-12"
                  />
                ) : (
                  <div data-tv-results-grid="1" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
                    {visibleGroups.map((group) => (
                      <AggregatedCard
                        key={group.key}
                        group={group}
                        sources={querySources}
                        onOpen={(item) => setDetailItem(item)}
                      />
                    ))}
                  </div>
                )}
                {filteredGroups.length > visibleCount && (
                  <div className="flex justify-center mt-4">
                    <button
                      className="btn-ghost btn-sm"
                      onClick={() => setVisibleCount((v) => v + RESULT_PAGE_SIZE)}
                    >
                      加载更多（还有 {filteredGroups.length - visibleCount} 部）
                    </button>
                  </div>
                )}
              </>
            ) : isSearching ? (
              <ResultsSkeleton />
            ) : searchQuery.isError ? (
              <ErrorState
                message={`搜索失败：${searchQuery.error.message}`}
                onRetry={() => void searchQuery.refetch()}
                className="!py-16"
              />
            ) : fuzzyGroups.length > 0 ? (
              <EmptyState
                icon="search"
                title={`暂未搜到片名包含「${urlQuery}」的片源`}
                description={`采集站返回了 ${fuzzyGroups.length} 部非精确匹配的兜底/最新列表（如刚上映新片通常暂未入库）。`}
                action={
                  <button
                    type="button"
                    onClick={() => setIncludeFuzzy(true)}
                    className="btn-ghost btn-sm border border-line"
                  >
                    仍要查看模糊结果 ({fuzzyGroups.length})
                  </button>
                }
                className="!py-16"
              />
            ) : (
              <EmptyState
                icon="search"
                title={failures.length > 0 ? `已响应的源里没有找到，另有 ${failures.length} 个源未响应` : '没有找到匹配的结果'}
                description={failures.length > 0 ? '可点上方「重试失败源」再试一次' : '请尝试其他关键词或更换点播源'}
                className="!py-16"
              />
            )}
          </section>
        )}

        {/* 首页推荐（有搜索时隐藏） */}
        {/* 精选门户首页（优酷 / 腾讯 / 爱奇艺风）：点击左上角 L Logo 返回此页 */}
        {isPortalHome && (
          <PortalHome
            onPickTitle={(title) => {
              setInput(title);
              runSearch(title);
            }}
            onOpenDiscover={(cat, customCatId) => {
              const sp = new URLSearchParams({ tab: 'discover' });
              if (cat) sp.set('cat', cat);
              if (customCatId) sp.set('customCat', customCatId);
              router.push(`/?${sp.toString()}`, { scroll: false });
            }}
          />
        )}

        {/* 点播片库多维筛选（点击顶栏「点播」或门户楼层「更多 ›」进入） */}
        {isDiscoverTab && (
          <RecommendSection
            forceCatalog
            initialCategory={urlCat || undefined}
            initialCustomCategory={activeCustomCategory}
            onPick={(title) => {
              setInput(title);
              runSearch(title);
            }}
          />
        )}
      </main>

      <SiteFooter />

      <DetailModal item={detailItem} onClose={() => setDetailItem(null)} />
    </div>
  );
}

function ResultsSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {Array.from({ length: 6 }).map((_, i) => (
        // 结构对齐真实结果卡（左侧缩略图 + 右侧文字块），避免占位与真实卡片形状不符
        <div key={i} className="card flex h-28 overflow-hidden">
          <div className="w-[105px] sm:w-[120px] shrink-0 bg-chip animate-pulse" />
          <div className="flex-1 p-2.5 space-y-2">
            <div className="h-4 w-3/4 rounded bg-chip animate-pulse" />
            <div className="h-3 w-1/2 rounded bg-chip animate-pulse" />
            <div className="h-3 w-full rounded bg-chip animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 无点播源 / 未勾选点播源时的引导（替代旧版首屏静默空白） */
function NoSourceGuide({ hasSources = false }: { hasSources?: boolean }) {
  return (
    <div className="border border-dashed border-line rounded-xl p-10 text-center max-w-lg mx-auto">
      <h3 className="text-content font-medium mb-2">{hasSources ? '尚未勾选点播源' : '先添加一个点播源'}</h3>
      <p className="text-sm text-muted leading-relaxed">
        {hasSources ? (
          <>点击右上角「设置」，勾选要参与搜索的点播源后重新搜索。</>
        ) : (
          <>
            {BRAND.fullTitle} 不内置任何采集站。点击右上角「设置 → 添加 API」，填入一个
            Apple CMS 采集站地址（如 <code className="text-accent text-xs">https://example.com/api.php/provide/vod</code>），
            勾选后即可开始搜索。
          </>
        )}
      </p>
    </div>
  );
}
