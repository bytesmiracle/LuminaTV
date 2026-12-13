'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from './icon';
import { focusElementForTv } from '@/lib/tv-mode';

const TV_KEYS_ROW1 = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
const TV_KEYS_ROW2 = ['J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R'];
const TV_KEYS_ROW3 = ['S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', '0'];
const TV_KEYS_ROW4 = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

const HOT_TV_KEYWORDS = [
  '庆余年',
  '狂飙',
  '唐朝诡事录',
  '三体',
  '凡人修仙传',
  '权力的游戏',
  '绝命毒师',
  '进击的巨人',
  '甄嬛传',
  '知否',
  '琅琊榜',
  'NBA',
];

const SEARCH_HISTORY_KEY = 'libretv-search-history';

function readRecentQueries(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 8);
  } catch {
    return [];
  }
}

export type TvSearchScope = 'vod' | 'recap' | 'live' | 'music';

const SCOPE_TABS: Array<{ id: TvSearchScope; label: string; placeholder: string; hot: string[] }> = [
  {
    id: 'vod',
    label: '搜影视/剧集',
    placeholder: '输入电影或剧名...',
    hot: HOT_TV_KEYWORDS,
  },
  {
    id: 'recap',
    label: '搜剧集速看',
    placeholder: '输入剧名搜全集解说...',
    hot: ['庆余年', '狂飙', '甄嬛传', '权力的游戏', '绝命毒师', '知否', '琅琊榜', '漫长的季节'],
  },
  {
    id: 'live',
    label: '搜电视频道',
    placeholder: '输入频道名，如 CCTV / 卫视 / 体育...',
    hot: ['CCTV-1', 'CCTV-5', 'CCTV-6', '湖南卫视', '浙江卫视', '凤凰中文', '体育', '电影'],
  },
  {
    id: 'music',
    label: '搜音乐/歌手',
    placeholder: '输入歌名或歌手名...',
    hot: ['周杰伦', '林俊杰', '陈奕迅', '邓紫棋', '孙燕姿', '五月天', '毛不易', '抖音热歌'],
  },
];

export function TvSearchModal({
  open,
  initialScope = 'vod',
  onClose,
}: {
  open: boolean;
  initialScope?: TvSearchScope;
  onClose: () => void;
}) {
  const router = useRouter();
  const [scope, setScope] = useState<TvSearchScope>(initialScope);
  const [query, setQuery] = useState('');
  const [recents, setRecents] = useState<string[]>([]);
  const [lanUrl, setLanUrl] = useState('');
  const firstKeyRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) setScope(initialScope);
  }, [open, initialScope]);

  useEffect(() => {
    if (!open) return;
    setRecents(readRecentQueries());
    const t = setTimeout(() => focusElementForTv(firstKeyRef.current), 60);
    fetch('/api/lan-info')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { lanUrl?: string; url?: string } | null) => {
        if (d?.lanUrl || d?.url) setLanUrl(d.lanUrl || d.url || '');
      })
      .catch(() => {});
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeScopeMeta = SCOPE_TABS.find((t) => t.id === scope) ?? SCOPE_TABS[0];

  const goSearch = (text: string) => {
    const q = text.trim();
    if (!q) return;
    onClose();
    if (scope === 'live') {
      router.push(`/live?q=${encodeURIComponent(q)}`);
    } else if (scope === 'music') {
      router.push(`/music?q=${encodeURIComponent(q)}`);
    } else if (scope === 'recap') {
      router.push(`/?tab=discover&cat=__recap__&rq=${encodeURIComponent(q)}`);
    } else {
      router.push(`/?s=${encodeURIComponent(q)}`);
    }
  };

  const appendChar = (ch: string) => setQuery((prev) => (prev + ch).slice(0, 40));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="TV 遥控搜索"
      className="fixed inset-0 z-[70] bg-black/92 backdrop-blur-md flex flex-col p-6 sm:p-10 overflow-y-auto"
    >
      <div className="max-w-5xl w-full mx-auto flex flex-col gap-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="w-3 h-3 rounded-full bg-accent shadow-[0_0_12px_rgba(245,158,11,0.8)]" />
            <h2 className="text-2xl font-bold text-white">遥控器搜片</h2>
            <span className="text-sm text-white/55">支持字母按键、键盘直输或右侧热词一键点选</span>
          </div>
          <button
            type="button"
            data-tv-focus="1"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-sm font-medium flex items-center gap-1.5"
          >
            <Icon name="close" className="w-4 h-4" />
            关闭 (返回)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {SCOPE_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              data-tv-focus="1"
              onClick={() => setScope(t.id)}
              className={`px-4 py-2 rounded-xl text-sm font-medium transition-colors ${
                scope === t.id
                  ? 'bg-accent text-on-accent font-semibold'
                  : 'bg-white/10 text-white/80 hover:bg-white/15'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* 顶部搜索框 */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            goSearch(query);
          }}
          className="flex items-center gap-3"
        >
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={activeScopeMeta.placeholder}
            className="input flex-1 h-12 text-lg px-4 bg-surface text-content"
          />
          <button
            type="submit"
            data-tv-focus="1"
            className="btn-primary h-12 px-7 text-base font-semibold shrink-0"
          >
            立即搜索
          </button>
          <button
            type="button"
            data-tv-focus="1"
            onClick={() => setQuery((prev) => prev.slice(0, -1))}
            className="btn-ghost h-12 px-4 text-sm shrink-0 bg-white/10 text-white"
          >
            退格
          </button>
          <button
            type="button"
            data-tv-focus="1"
            onClick={() => setQuery('')}
            className="btn-ghost h-12 px-4 text-sm shrink-0 bg-white/10 text-white"
          >
            清空
          </button>
        </form>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* 左侧：TV 遥控器虚拟大键盘 */}
          <div className="lg:col-span-7 bg-surface/80 border border-line/70 rounded-2xl p-4 space-y-2">
            <div className="text-xs text-faint mb-1">遥控器虚拟键盘（方向键选择 · OK 输入）</div>
            {[TV_KEYS_ROW1, TV_KEYS_ROW2, TV_KEYS_ROW3, TV_KEYS_ROW4].map((row, rIdx) => (
              <div key={rIdx} className="grid grid-cols-9 gap-2">
                {row.map((ch, cIdx) => (
                  <button
                    key={ch}
                    ref={rIdx === 0 && cIdx === 0 ? firstKeyRef : undefined}
                    type="button"
                    data-tv-focus="1"
                    onClick={() => appendChar(ch)}
                    className="h-11 rounded-xl bg-chip hover:bg-accent hover:text-on-accent text-content text-base font-semibold transition-colors"
                  >
                    {ch}
                  </button>
                ))}
              </div>
            ))}
            <div className="grid grid-cols-3 gap-2 pt-1">
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => appendChar(' ')}
                className="h-10 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
              >
                空格
              </button>
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => setQuery((prev) => prev.slice(0, -1))}
                className="h-10 rounded-xl bg-chip hover:bg-chip-hover text-content text-sm font-medium"
              >
                删除一字
              </button>
              <button
                type="button"
                data-tv-focus="1"
                onClick={() => goSearch(query)}
                className="h-10 rounded-xl bg-accent text-on-accent text-sm font-semibold"
              >
                确认搜索
              </button>
            </div>
          </div>

          {/* 右侧：热门搜索 + 最近搜索 */}
          <div className="lg:col-span-5 flex flex-col gap-4">
            <div className="bg-surface/80 border border-line/70 rounded-2xl p-4">
              <div className="text-sm font-semibold text-content mb-3">热门推荐（一键直达）</div>
              <div className="flex flex-wrap gap-2">
                {activeScopeMeta.hot.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    data-tv-focus="1"
                    onClick={() => goSearch(kw)}
                    className="px-3.5 py-2 rounded-xl bg-chip hover:bg-accent hover:text-on-accent text-content text-sm font-medium transition-colors"
                  >
                    {kw}
                  </button>
                ))}
              </div>
            </div>

            {recents.length > 0 && (
              <div className="bg-surface/80 border border-line/70 rounded-2xl p-4">
                <div className="text-sm font-semibold text-content mb-2.5">最近搜索</div>
                <div className="flex flex-wrap gap-2">
                  {recents.map((kw) => (
                    <button
                      key={kw}
                      type="button"
                      data-tv-focus="1"
                      onClick={() => goSearch(kw)}
                      className="px-3 py-1.5 rounded-xl bg-chip/80 hover:bg-accent hover:text-on-accent text-muted hover:text-on-accent text-sm transition-colors"
                    >
                      {kw}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {lanUrl && (
              <div className="rounded-2xl border border-accent/30 bg-accent/10 px-4 py-3 text-xs text-content/90">
                手机打字更快：同一 Wi-Fi 下手机浏览器打开 <span className="font-mono text-accent font-semibold">{lanUrl}</span> 即可搜片或配置订阅源。
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
