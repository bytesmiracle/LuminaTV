import { describe, expect, it } from 'vitest';
import { findNextFocusable, resolveTvMode, type FocusCandidate, type SimpleRect } from './tv-mode';

function rect(left: number, top: number, width = 160, height = 90): SimpleRect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

describe('tv-mode resolution & spatial navigation', () => {
  it('resolves TV mode from query override, setting, and native flag', () => {
    expect(resolveTvMode('auto', null, false)).toBe(false);
    expect(resolveTvMode('auto', null, true)).toBe(true);
    expect(resolveTvMode('on', null, false)).toBe(true);
    expect(resolveTvMode('off', null, true)).toBe(false);
    expect(resolveTvMode('off', '1', false)).toBe(true);
    expect(resolveTvMode('on', '0', true)).toBe(false);
  });

  it('moves predictably across a 2x3 poster grid', () => {
    const items: FocusCandidate<string>[] = [
      { el: 'r0c0', rect: rect(200, 100) },
      { el: 'r0c1', rect: rect(380, 100) },
      { el: 'r0c2', rect: rect(560, 100) },
      { el: 'r1c0', rect: rect(200, 220) },
      { el: 'r1c1', rect: rect(380, 220) },
      { el: 'r1c2', rect: rect(560, 220) },
    ];

    expect(findNextFocusable(items[0].rect, items, 'ArrowRight')).toBe('r0c1');
    expect(findNextFocusable(items[1].rect, items, 'ArrowLeft')).toBe('r0c0');
    expect(findNextFocusable(items[1].rect, items, 'ArrowDown')).toBe('r1c1');
    expect(findNextFocusable(items[4].rect, items, 'ArrowUp')).toBe('r0c1');
    expect(findNextFocusable(items[2].rect, items, 'ArrowRight')).toBeNull();
  });

  it('jumps from left rail into content area and back', () => {
    const rail: FocusCandidate<string> = { el: 'rail-home', rect: rect(12, 120, 120, 48) };
    const card: FocusCandidate<string> = { el: 'card-1', rect: rect(200, 100, 220, 140) };
    const all = [rail, card];
    expect(findNextFocusable(rail.rect, all, 'ArrowRight')).toBe('card-1');
    expect(findNextFocusable(card.rect, all, 'ArrowLeft')).toBe('rail-home');
  });
});
