import { expect } from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { configurationViolations, createTestApp } from '@spinajs/testing';
import { CACHE_CONFIGURATION_SCHEMA } from '../src/index.js';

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

  it('refuses a consistency outside its enum and a breaker without failures', async () => {
    expect(await configurationViolations({ schemas: [CACHE_CONFIGURATION_SCHEMA], config: { cache: { caches: { a: { consistency: 'loose' } }, breaker: { failures: 0 } } } })).to.have.members(['cache.caches.a.consistency', 'cache.breaker.failures']);
  });

  it('fills the defaults through CacheConfigBootstrapper once the schema registered at import is gone', async () => {
    const schemas = (): object[] => DI.get(Array.ofType<object>('__configurationSchema__')) ?? [];
    const saved = [...schemas()];
    // What a test that uncaches the schemas leaves: only a Bootstrapper registers the schema again.
    DI.uncache('__configurationSchema__');
    try {
      const bare = await createTestApp({ config: {}, bootstrap: false });
      try {
        expect(bare.config.get(['cache'])).to.eq(undefined);
      } finally {
        await bare.dispose();
      }
      const app = await createTestApp({ config: {} });
      try {
        expect(app.config.get(['cache'])).to.deep.eq(shipped.cache);
      } finally {
        await app.dispose();
      }
    } finally {
      DI.uncache('__configurationSchema__');
      for (const schema of saved) DI.register(schema).asValue('__configurationSchema__');
    }
  });
});
