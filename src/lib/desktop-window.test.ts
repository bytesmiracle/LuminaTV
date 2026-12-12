import { describe, expect, it } from 'vitest';
import { appendStandaloneParam } from './desktop-window';

describe('desktop-window helpers', () => {
  it('appendStandaloneParam 正确保留已有查询参数并追加 standalone=1', () => {
    expect(appendStandaloneParam('/watch?source=s1&id=123&index=0')).toBe(
      '/watch?source=s1&id=123&index=0&standalone=1'
    );
    expect(appendStandaloneParam('/watch?source=s1&standalone=1')).toBe('/watch?source=s1&standalone=1');
    expect(appendStandaloneParam('/live')).toBe('/live?standalone=1');
  });
});
