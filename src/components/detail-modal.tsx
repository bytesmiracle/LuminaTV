'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { episodeList, episodeNavigation } from '@/lib/episode-list';
import { EpisodeFilters } from '@/components/episode-filters';
import { api } from '@/lib/client-api';
import type { SearchResultItem, VideoDetail } from '@/lib/types';
import { buildWatchUrl } from '@/lib/utils';
import { formatRemarks } from '@/lib/remarks';
import { SmartImage } from './smart-image';
import { useAppFields, resolveSource } from '@/lib/store';
import { useMiniPlayerStore } from '@/lib/mini-player';
import {
  appendStandaloneParam,
  isDesktopApp,
  isStandalonePopup,
  openPlayerWindow,
} from '@/lib/desktop-window';
import { useToast } from './toast';
import { cn } from '@/lib/utils';
import { addSearchHistory } from '@/lib/db';
import { copyToClipboard } from '@/lib/clipboard';
import { EmptyState, ErrorState, LoadingState } from './states';
import { useFocusTrap } from './use-focus-trap';
import { useTvMode } from './tv-shell';
import { focusElementForTv } from '@/lib/tv-mode';
import { Icon } from './icon';

/**
 * 详情弹窗：剧集列表 + 排序 + 复制链接。
 * 剧集点击 → /watch 路由（URL 携带定位参数，可分享、可后退）。
 */

export function DetailModal({ item, onClose }: { item: SearchResultItem | null; onClose: () => void }) {
  const store = useAppFields(
    'customAPIs',
    'customImageProxy',
    'envSources',
    'imageProxyMode',
    'proxyPlayback',
  );
  const tvActive = useTvMode();
  const router = useRouter();
  const { toast } = useToast();
  const [detail, setDetail] = useState<VideoDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [group, setGroup] = useState('全部');
  const [reversed, setReversed] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // 打开时把焦点移入弹窗、Tab 圈闭在弹窗内、关闭后归还焦点
  useFocusTrap(Boolean(item), panelRef);

  useEffect(() => setPosterFailed(false), [item?.pic, store.imageProxyMode, store.customImageProxy]);

  // TV 模式详情加载完毕后自动聚焦第一集按钮，按 OK 立即开播
  useEffect(() => {
    if (!tvActive || !item || loading || !detail) return;
    const t = setTimeout(() => {
      const firstEp = panelRef.current?.querySelector<HTMLElement>('[data-tv-first-ep="1"]');
      if (firstEp) focusElementForTv(firstEp);
    }, 60);
    return () => clearTimeout(t);
  }, [tvActive, item, loading, detail]);

  // 弹窗打开期间锁定背景滚动
  useEffect(() => {
    if (!item) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [item]);

  useEffect(() => {
    setGroup('全部');
    if (!item) {
      setDetail(null);
      setError('');
      return;
    }
    const source = resolveSource(store, item.sourceKey, {
      url: item.sourceUrl,
      name: item.sourceName,
    });
    if (!source) {
      setError('点播源配置不存在（可能已被删除），请在设置中重新添加');
      return;
    }
    setLoading(true);
    setError('');
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    api
      .detail(item.vodId, source, controller.signal)
      .then((d) => setDetail(d))
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : '获取详情失败');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  useEffect(() => {
    if (!item) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [item, onClose]);

  if (!item) return null;

  const list = episodeList(detail?.episodeTitles, detail?.episodes.length ?? 0, detail?.videoInfo.typeName);
  const { indices, selected } = episodeNavigation(list, group, 0);
  const episodes = reversed ? [...indices].reverse() : indices;
  const info = detail?.videoInfo;

  const play = (index: number) => {
    if (!detail || !detail.episodes[index]) return;
    addSearchHistory(item.name).catch(() => {});
    const watchHref = buildWatchUrl({
      sourceKey: item.sourceKey,
      vodId: item.vodId,
      index,
      title: item.name,
      sourceUrl: item.sourceUrl,
    }) + (selected === '全部' ? '' : '&episodeGroup=' + encodeURIComponent(selected));
    // 若点播悬浮小窗正在播放，选新源/新集直接在该小窗里无缝切换
    const curVod = useMiniPlayerStore.getState().vod;
    if (curVod && !curVod.mvId && !curVod.shortsId) {
      useMiniPlayerStore.getState().openMiniPlayer({
        mode: 'vod',
        watchHref,
        url: detail.episodes[index],
        title: item.name,
        episodeLabel: list.named ? list.labels[index] : detail.episodes.length > 1 ? `第${index + 1}集` : undefined,
        currentTime: 0,
        proxyPlayback: store.proxyPlayback,
        autoPlayOnSwitch: true,
      });
      toast(`已在悬浮小窗切换：${item.name}`, 'success');
      onClose();
      return;
    }
    // 桌面原生应用主界面：直接弹出无头独立播放器窗口，关闭主界面到托盘不中断播放
    if (isDesktopApp() && !isStandalonePopup()) {
      openPlayerWindow({
        id: 'vod',
        url: appendStandaloneParam(watchHref),
        title: item.name,
        width: 1180,
        height: 680,
        topmost: false,
      });
      onClose();
      return;
    }
    router.push(watchHref);
  };

  const copyLinks = async () => {
    if (!detail) return;
    const ok = await copyToClipboard(detail.episodes.join('\n'));
    if (ok) toast('播放链接已复制', 'success');
    else toast('复制失败，请检查浏览器权限', 'error');
  };

  // 备注与卡片同源，同样归一化，避免同一部剧在两处显示不同文案
  const remarks = formatRemarks(info?.remarks);
  const metaRows = [
    info?.typeName && ['类型', info.typeName],
    info?.year && ['年份', info.year],
    info?.area && ['地区', info.area],
    info?.director && ['导演', info.director],
    info?.actor && ['主演', info.actor],
    remarks && ['备注', remarks],
  ].filter(Boolean) as [string, string][];

  // 清理采集站简介里自带的原始 HTML 标签（如 <p>&nbsp;...</p>）
  const cleanDesc = info?.desc
    ? info.desc
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

  return (
    <div
      className="fixed top-0 right-0 bottom-0 left-0 z-[60] flex items-end sm:items-start justify-center sm:overflow-y-auto bg-black/80 sm:py-10 px-0 sm:px-4 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        // 手机：贴底全宽底部面板（顶部圆角 + 安全区）；平板/桌面：居中弹窗
        className="bg-surface-raised rounded-t-2xl sm:rounded-xl w-full max-w-3xl shadow-2xl animate-slide-up outline-none max-h-[92%] sm:max-h-none flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label={`${item.name} 详情`}
      >
        <div className="flex items-start justify-between gap-4 p-5 pb-3 border-b border-line shrink-0">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-content break-words">{item.name}</h2>
            <span className="text-sm text-faint">{item.sourceName}</span>
          </div>
          <button
            className="p-1.5 rounded-md text-muted hover:text-content hover:bg-hover shrink-0"
            onClick={onClose}
            aria-label="关闭"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="p-5 pt-4 pb-[calc(1.25rem_+_env(safe-area-inset-bottom))] sm:pb-5 flex-1 min-h-0 overflow-y-auto overscroll-contain scrollbar-thin">
          {loading && <LoadingState label="正在获取剧集信息..." />}

          {!loading && error && <ErrorState message={error || '获取失败'} />}

          {!loading && !error && detail && (
            <>
              <div className="flex gap-4 mb-4">
                {item?.pic && !posterFailed && (
                  <SmartImage
                    url={item.pic}
                    mode={store.imageProxyMode}
                    customProxy={store.customImageProxy}
                    alt={item.name}
                    // 显式宽高替代 aspect-[2/3]，防止老旧 Chromium WebView（<87）padding-top:150% 按父 flex 宽度撑出 800px 超长海报把播放按钮顶出屏幕
                    className="w-24 h-36 sm:w-32 sm:h-48 object-cover rounded-lg bg-chip shrink-0 self-start"
                    loading="eager"
                    onExhausted={() => setPosterFailed(true)}
                  />
                )}
                <div className="min-w-0 flex-1 space-y-2.5">
                  {metaRows.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
                      {metaRows.map(([k, v]) => (
                        <div key={k} className="truncate" title={`${k}: ${v}`}>
                          <span className="text-faint">{k}:</span>{' '}
                          <span className="text-content">{v}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {cleanDesc && (
                    <p className="text-sm text-muted leading-relaxed line-clamp-3">{cleanDesc}</p>
                  )}
                  {episodes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        data-tv-focus="1"
                        data-tv-first-ep="1"
                        onClick={() => play(episodes[0])}
                        className="btn-primary px-5 py-2 text-sm font-bold"
                      >
                        ▶ 立即播放{episodes.length > 1 ? `（${list.named ? list.labels[episodes[0]] : `第${episodes[0] + 1}集`}）` : ''}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {episodes.length > 0 ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => setReversed((v) => !v)}
                        aria-label={reversed ? '切换为正序排列' : '切换为倒序排列'}
                        title="调整剧集列表的排列顺序"
                      >
                        <Icon
                          name="arrowDown"
                          className={cn('w-3.5 h-3.5 transition-transform', reversed && 'rotate-180')}
                        />
                        {reversed ? '正序排列' : '倒序排列'}
                      </button>
                      <span className="text-sm text-faint">共 {episodes.length} 集</span>
                    </div>
                    {!tvActive && (
                      <button className="btn-primary btn-sm" onClick={copyLinks}>
                        复制链接
                      </button>
                    )}
                  </div>
                  <EpisodeFilters filters={list.filters} selected={selected} onSelect={setGroup} />
                  <div key={selected} className={cn(
                    'grid gap-2 max-h-[40vh] overflow-y-auto scrollbar-thin pr-1',
                    list.named ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-4 sm:grid-cols-5 md:grid-cols-7'
                  )}>
                    {episodes.map((realIndex) => {
                      return (
                        <button
                          key={realIndex}
                          data-tv-focus="1"
                          title={list.names[realIndex]}
                          className={list.named
                            ? 'bg-chip hover:bg-chip-hover rounded-lg p-2 text-sm text-left break-words'
                            : 'btn-ghost btn-sm !px-1 text-center'}
                          onClick={() => play(realIndex)}
                        >
                          {list.named ? list.labels[realIndex] : realIndex + 1}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <EmptyState
                  icon="alert"
                  title="未找到播放资源"
                  description="该视频可能暂时无法播放，请尝试其他视频"
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
