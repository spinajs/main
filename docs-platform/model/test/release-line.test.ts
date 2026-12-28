import { describe, expect, it } from 'vitest';
import { releaseLine, whatsNewPages } from '../src/release-line.ts';

const FIRST = ['README.md', 'whats-new-4.0.md', 'http/whats-new-3.0.md'];
const WITH_4_1 = ['whats-new-4.1.md', ...FIRST];

describe('releaseLine', () => {
  it.each([
    ['3.0.23', FIRST, 'next', 'v4 (next)', 'whats-new-4.0.md'],
    ['3.0.23', WITH_4_1, 'next', 'v4 (next)', 'whats-new-4.0.md'],
    ['4.0.0-rc.1', FIRST, 'next', 'v4 (next)', 'whats-new-4.0.md'],
    ['4.1.0-rc.1', WITH_4_1, 'released', 'v4.0', 'whats-new-4.0.md'],
    ['4.0.0', FIRST, 'released', 'v4.0', 'whats-new-4.0.md'],
    ['4.0.3', FIRST, 'released', 'v4.0', 'whats-new-4.0.md'],
    ['4.0.3', WITH_4_1, 'released', 'v4.0', 'whats-new-4.0.md'],
    ['4.1.0', FIRST, 'released', 'v4.1', 'whats-new-4.0.md'],
    ['4.1.0', WITH_4_1, 'released', 'v4.1', 'whats-new-4.1.md'],
  ])('%s with %j is %s, %s, %s', (version, sourcePaths, state, label, whatsNew) => {
    expect(releaseLine(version, sourcePaths)).toEqual({ state, label, whatsNew });
  });

  it('orders minors as numbers', () => {
    expect(releaseLine('4.10.0', ['whats-new-4.10.md', 'whats-new-4.9.md'])?.whatsNew).toBe('whats-new-4.10.md');
  });

  it("has no answer without a What's new page and refuses a value that is no version", () => {
    expect(releaseLine('4.0.0', ['README.md'])).toBeUndefined();
    expect(() => releaseLine('latest', FIRST)).toThrow('"latest" is not a package version');
  });
});

describe('whatsNewPages', () => {
  it('lists the pages newest first and knows which minors are released', () => {
    const pages = whatsNewPages('4.1.0-rc.1', ['whats-new-4.0.md', 'whats-new-4.10.md', 'whats-new-4.1.md', 'http/whats-new-3.0.md']);
    expect(pages.map(({ version, released }) => [version, released])).toEqual([
      ['4.10', false],
      ['4.1', false],
      ['4.0', true],
    ]);
  });
});
