import { describe, expect, it } from 'vitest';
import { matchEpisodeIndex } from './failover';

describe('换源后的集数定位', () => {
  it('新源有对应集数时保持当前集', () => {
    expect(matchEpisodeIndex(11, 24)).toBe(11);
    expect(matchEpisodeIndex(0, 1)).toBe(0);
  });
  it('新源集数不够时不可用，而不是跳回第 1 集', () => {
    expect(matchEpisodeIndex(11, 11)).toBeNull();
    expect(matchEpisodeIndex(0, 0)).toBeNull();
  });
});
