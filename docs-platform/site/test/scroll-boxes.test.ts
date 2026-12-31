import { describe, expect, it } from 'vitest';
import { markScrollBox, widenScrollBox } from '../src/scripts/scroll-boxes.ts';

function fakeBox(scrollWidth: number) {
  const attrs = new Map<string, string>();
  return {
    attrs,
    scrollLeft: 0,
    scrollWidth,
    clientWidth: 350,
    toggleAttribute: (name: string, force: boolean) => { if (force) attrs.set(name, ''); else attrs.delete(name); },
    setAttribute: (name: string, value: string) => { attrs.set(name, value); },
    removeAttribute: (name: string) => { attrs.delete(name); },
  };
}

describe('markScrollBox', () => {
  it('makes a box that scrolls a named tab stop and ends the fade at the last column', () => {
    const box = fakeBox(900);
    markScrollBox(box);
    expect(Object.fromEntries(box.attrs)).toEqual({ 'data-scrolls': '', 'data-more': '', tabindex: '0', role: 'group', 'aria-label': 'Scrolls sideways' });
    box.scrollLeft = 549.5;
    markScrollBox(box);
    expect(box.attrs.has('data-more')).toBe(false);
    expect(box.attrs.get('tabindex')).toBe('0');
  });

  it('takes the tab stop away when the content fits again', () => {
    const box = fakeBox(900);
    markScrollBox(box);
    box.scrollWidth = 351;
    markScrollBox(box);
    expect(box.attrs.size).toBe(0);
  });
});

describe('widenScrollBox', () => {
  it.each([
    ['much too wide', 500, true],
    ['nearly fits', 380, false],
  ])('decides by the narrow width of a table that is wide already: %s', (_, narrow, wide) => {
    const box = fakeBox(900);
    box.setAttribute('data-wide', '');
    Object.defineProperty(box, 'scrollWidth', { get: () => (box.attrs.has('data-wide') ? 900 : narrow) });
    widenScrollBox(box);
    expect(box.attrs.has('data-wide')).toBe(wide);
  });
});
