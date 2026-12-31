import { describe, expect, it } from 'vitest';

import { normalizePageId, sectionKey } from '../src/store/ids.ts';

const ORIGIN = 'https://docs.example.com';

describe('normalizePageId', () => {
  it.each([
    ['di/01-registering-services', 'di/01-registering-services'],
    ['/di/01-registering-services/', 'di/01-registering-services'],
    ['https://docs.example.com/di/01-registering-services/#how-it-works', 'di/01-registering-services'],
    ['docs/di/01-registering-services.md', 'di/01-registering-services'],
    ['di/README.md', 'di'],
    ['di/README', 'di'],
    ['README.md', 'docs'],
    ['docs/README.md', 'docs'],
    ['https://docs.example.com/docs/#start-here', 'docs'],
    ['/', 'docs'],
    ['', 'docs'],
    ['upgrading/4.0', 'upgrading/4.0'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizePageId(input, ORIGIN)).toBe(expected);
  });
});

describe('sectionKey', () => {
  it('accepts a slug, an anchor or heading text', () => {
    expect(sectionKey('#How-It-Works')).toEqual({ slug: 'how-it-works', loose: 'howitworks' });
    expect(sectionKey('How it works').loose).toBe('howitworks');
  });
});
