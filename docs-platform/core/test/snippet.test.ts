import { describe, expect, it } from 'vitest';

import { makeSnippet } from '../src/store/snippet.ts';

describe('makeSnippet', () => {
  it('returns short text unchanged', () => {
    expect(makeSnippet('Short text.', ['text'])).toBe('Short text.');
  });

  it('centers the window on the first matched term', () => {
    const text = `${'lead '.repeat(100)}the singleton lives here ${'tail '.repeat(100)}`;
    const snippet = makeSnippet(text, ['singleton'], 80);
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet).toContain('singleton');
    expect(snippet.length).toBeLessThanOrEqual(82);
  });

  it('starts at the beginning when no term matches', () => {
    expect(makeSnippet('a '.repeat(200), ['zzz'], 20)).toBe(`${'a '.repeat(10).trim()}…`);
  });
});
