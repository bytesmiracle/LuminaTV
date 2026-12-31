/** 换源后沿用当前集；新源没有这一集时返回 null（跳回第 1 集会让用户从头看起） */
export function matchEpisodeIndex(currentIndex: number, episodeCount: number): number | null {
  return currentIndex < episodeCount ? currentIndex : null;
}
