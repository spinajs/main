import { describe, expect, it } from 'vitest';

import { takeWindow } from '../src/tools/output-window.ts';

const TEXT = `${'a'.repeat(30)}\n## B\n${'b'.repeat(30)}`;

describe('takeWindow', () => {
  it('returns everything when it fits', () => {
    expect(takeWindow('short', 0, 50)).toEqual({ text: 'short', start: 0, end: 5, total: 5 });
  });

  it('cuts before a heading and points at the rest', () => {
    const first = takeWindow(TEXT, 0, 50);
    expect(first).toEqual({ text: `${'a'.repeat(30)}\n`, start: 0, end: 31, total: 66, nextOffset: 31 });
    const second = takeWindow(TEXT, 31, 50);
    expect(second.text).toBe(`## B\n${'b'.repeat(30)}`);
    expect(second.nextOffset).toBeUndefined();
  });

  it('cuts hard when no boundary is near', () => {
    expect(takeWindow('x'.repeat(100), 0, 40)).toMatchObject({ end: 40, nextOffset: 40 });
  });

  it('clamps an offset past the end', () => {
    expect(takeWindow('abc', 10, 40)).toEqual({ text: '', start: 3, end: 3, total: 3 });
  });
});
