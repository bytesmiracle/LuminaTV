import type { episodeList } from '@/lib/episode-list';

export function EpisodeFilters({
  filters,
  selected,
  onSelect,
}: {
  filters: ReturnType<typeof episodeList>['filters'];
  selected: string;
  onSelect: (group: string) => void;
}) {
  if (!filters.length) return null;
  return (
    <div role="group" aria-label="按节目类型筛选" className="flex flex-wrap gap-1.5 mb-2 shrink-0">
      {filters.map(({ label, count }) => (
        <button
          type="button"
          key={label}
          data-tv-focus="1"
          aria-pressed={selected === label}
          title="筛选后，上一集、下一集和连播仅在该分类内切换"
          onClick={() => onSelect(label)}
          className={`rounded-full px-2.5 py-1 text-xs ${selected === label
            ? 'bg-accent text-on-accent'
            : 'bg-chip text-muted hover:text-content'}`}
        >
          {label} {count}
        </button>
      ))}
    </div>
  );
}
