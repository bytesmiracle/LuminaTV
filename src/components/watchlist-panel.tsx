'use client';

import { useRouter } from 'next/navigation';
import { Drawer } from './drawer';
import { SmartImage } from './smart-image';
import { EmptyState } from './states';
import { Icon } from './icon';
import { useAppStore } from '@/lib/store';
import { useWatchlistStore } from '@/lib/watchlist';

/** 点播「想看 / 追剧收藏」抽屉面板 */
export function WatchlistPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const items = useWatchlistStore((s) => s.items);
  const remove = useWatchlistStore((s) => s.remove);
  const clear = useWatchlistStore((s) => s.clear);
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);

  const openTitle = (title: string) => {
    onClose();
    router.push(`/?s=${encodeURIComponent(title)}`, { scroll: false });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`追剧收藏（${items.length}）`}
      subheader={
        items.length > 0 ? (
          <div className="flex items-center justify-between text-xs text-faint">
            <span>点击影片卡片即可一键全源搜索播放</span>
            <button
              type="button"
              onClick={clear}
              className="text-faint hover:text-danger transition-colors"
            >
              清空收藏
            </button>
          </div>
        ) : undefined
      }
    >
      {items.length === 0 ? (
        <EmptyState
          title="还没有收藏的影片"
          description="在首页、片库或搜索结果卡片上点击星标，即可加入想看 / 追剧清单"
        />
      ) : (
        <div className="space-y-2.5">
          {items.map((item) => (
            <div
              key={item.title}
              className="flex items-center gap-3 p-2 rounded-xl border border-line bg-card hover:border-accent/45 transition-colors group"
            >
              <button
                type="button"
                onClick={() => openTitle(item.title)}
                className="flex items-center gap-3 flex-1 min-w-0 text-left"
              >
                <div className="w-11 h-16 rounded-lg bg-chip overflow-hidden shrink-0 border border-line/60">
                  {item.cover ? (
                    <SmartImage
                      url={item.cover}
                      mode={imageProxyMode}
                      customProxy={customImageProxy}
                      alt={item.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[10px] text-faint">
                      无图
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-content truncate group-hover:text-accent transition-colors">
                    {item.title}
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 text-[11px] text-faint flex-wrap">
                    {item.rating && (
                      <span className="text-amber-500 font-medium tabular-nums">★ {item.rating}</span>
                    )}
                    {item.year && <span>{item.year}</span>}
                    {item.typeName && <span>{item.typeName}</span>}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => remove(item.title)}
                aria-label={`移出收藏：${item.title}`}
                title="移出收藏"
                className="p-2 rounded-lg text-faint hover:text-danger hover:bg-hover transition-colors shrink-0"
              >
                <Icon name="trash" className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </Drawer>
  );
}
