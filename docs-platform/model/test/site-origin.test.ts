import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SITE_ORIGIN,
  PLACEHOLDER_SITE_ORIGIN,
  assertPublicOrigin,
  isPlaceholderOrigin,
  isWorkersDevOrigin,
  normalizeOrigin,
} from '../src/site-origin.ts';

describe('normalizeOrigin', () => {
  it('drops trailing slashes and surrounding space', () => {
    expect(normalizeOrigin(' https://docs.test/// ')).toBe('https://docs.test');
  });

  it('refuses a path, a query or a missing scheme', () => {
    expect(() => normalizeOrigin('https://docs.test/v4')).toThrow(/scheme and host only/);
    expect(() => normalizeOrigin('https://docs.test?x=1')).toThrow(/scheme and host only/);
    expect(() => normalizeOrigin('docs.test')).toThrow(/scheme and host only/);
  });
});

describe('placeholder and workers.dev detection', () => {
  it('treats example.com and its subdomains as the placeholder', () => {
    expect(isPlaceholderOrigin(PLACEHOLDER_SITE_ORIGIN)).toBe(true);
    expect(isPlaceholderOrigin('https://example.com')).toBe(true);
    expect(isPlaceholderOrigin('https://docs.test')).toBe(false);
  });

  it('recognises workers.dev hosts', () => {
    expect(isWorkersDevOrigin('https://spinajs-docs.acme.workers.dev')).toBe(true);
    expect(isWorkersDevOrigin('https://docs.test')).toBe(false);
  });

  it('keeps the default a valid origin', () => {
    expect(normalizeOrigin(DEFAULT_SITE_ORIGIN)).toBe(DEFAULT_SITE_ORIGIN);
  });
});

describe('assertPublicOrigin', () => {
  it('returns a normalized public https origin', () => {
    expect(assertPublicOrigin('https://docs.test/')).toBe('https://docs.test');
  });

  it('refuses unset, http, the placeholder and workers.dev by default', () => {
    expect(() => assertPublicOrigin(undefined)).toThrow(/DOCS_SITE_ORIGIN is not set/);
    expect(() => assertPublicOrigin('  ')).toThrow(/DOCS_SITE_ORIGIN is not set/);
    expect(() => assertPublicOrigin('http://docs.test')).toThrow(/https/);
    expect(() => assertPublicOrigin(PLACEHOLDER_SITE_ORIGIN)).toThrow(/placeholder/);
    expect(() => assertPublicOrigin('https://spinajs-docs.acme.workers.dev')).toThrow(/workers\.dev/);
  });

  it('accepts workers.dev when allowed', () => {
    expect(assertPublicOrigin('https://spinajs-docs.acme.workers.dev', { allowWorkersDev: true })).toBe('https://spinajs-docs.acme.workers.dev');
  });
});
