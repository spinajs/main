import { expect } from 'chai';
import 'mocha';
import { configurationViolations, createTestApp } from '@spinajs/testing';
import { CACHE_CONFIGURATION_SCHEMA, CacheService, MemoryCacheStore } from '../src/index.js';

const shipped = {
  cache: {
    maxTtl: '1h',
    ttlJitter: 0.1,
    breaker: { failures: 5, resetAfter: '10s' },
    caches: { default: { store: 'MemoryCacheStore', maxEntries: 50000, maxBytes: 134217728, consistency: 'eventual' } },
  },
};

describe('cache config defaults', () => {
  it('ships the values the schema fills into an empty cache section', async () => {
    const app = await createTestApp({ config: {}, scope: 'child', bootstrap: false, schemas: [CACHE_CONFIGURATION_SCHEMA] });
    try {
      expect(app.config.get(['cache'])).to.deep.eq(shipped.cache);
    } finally {
      await app.dispose();
    }
  });

  it('fills the entry defaults of a named cache and keeps the cache default when only others are named', async () => {
    const app = await createTestApp({ config: { cache: { caches: { reports: { store: 'TieredCacheStore', lower: 'X' } } } }, scope: 'child', bootstrap: false, schemas: [CACHE_CONFIGURATION_SCHEMA] });
    try {
      expect(app.config.get(['cache', 'caches'])).to.deep.eq({
        default: shipped.cache.caches.default,
        reports: { store: 'TieredCacheStore', lower: 'X', maxEntries: 50_000, maxBytes: 134_217_728, consistency: 'eventual' },
      });
    } finally {
      await app.dispose();
    }
  });

  it('gives a MemoryCacheStore made without options the bounds of the default cache', async () => {
    const app = await createTestApp({ config: {}, scope: 'child', bootstrap: false });
    try {
      const configured = new MemoryCacheStore();
      await configured.configure((await app.resolve(CacheService)).settings('default'));
      const bounds = (store: MemoryCacheStore): unknown[] => ['entries', 'maxTags', 'maxTtlMs'].map((key): unknown => Reflect.get(store, key));
      expect(bounds(new MemoryCacheStore())).to.deep.eq(bounds(configured));
    } finally {
      await app.dispose();
    }
  });

  it('refuses a consistency outside its enum and a breaker without failures', async () => {
    expect(await configurationViolations({ schemas: [CACHE_CONFIGURATION_SCHEMA], config: { cache: { caches: { a: { consistency: 'loose' } }, breaker: { failures: 0 } } } })).to.have.members(['cache.caches.a.consistency', 'cache.breaker.failures']);
  });

  it('refuses a cache name that cannot be a part of a configuration path', async () => {
    expect(await configurationViolations({ schemas: [CACHE_CONFIGURATION_SCHEMA], config: { cache: { caches: { 'reports.daily': {} } } } })).to.not.be.empty;
    expect(await configurationViolations({ schemas: [CACHE_CONFIGURATION_SCHEMA], config: { cache: { caches: { 'reports-of/acme': {} } } } })).to.be.empty;
  });

  it('fills the defaults from the registration made at import', async () => {
    const app = await createTestApp({ config: {}, bootstrap: false });
    try {
      expect(app.config.get(['cache'])).to.deep.eq(shipped.cache);
    } finally {
      await app.dispose();
    }
  });
});
