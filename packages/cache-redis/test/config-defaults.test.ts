import { expect } from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import { CACHE_REDIS_CONFIGURATION_SCHEMA } from '../src/index.js';

const shipped = { cache: { redis: { keyPrefix: 'cache:', commandTimeout: 500, maxRetriesPerRequest: 1 } } };

describe('cache-redis config defaults', () => {
  it('ships the values the schema fills into an empty cache.redis section', async () => {
    const app = await createTestApp({ config: {}, scope: 'child', bootstrap: false, schemas: [CACHE_REDIS_CONFIGURATION_SCHEMA] });
    try {
      expect(app.config.get(['cache', 'redis'])).to.deep.eq(shipped.cache.redis);
    } finally {
      await app.dispose();
    }
  });

  it('fills the defaults through CacheRedisConfigBootstrapper once the schema registered at import is gone', async () => {
    const schemas = (): object[] => DI.get(Array.ofType<object>('__configurationSchema__')) ?? [];
    const saved = [...schemas()];
    // What a test that uncaches the schemas leaves: only a Bootstrapper registers the schema again.
    DI.uncache('__configurationSchema__');
    try {
      const bare = await createTestApp({ config: {}, bootstrap: false });
      try {
        expect(bare.config.get(['cache', 'redis'])).to.eq(undefined);
      } finally {
        await bare.dispose();
      }
      const app = await createTestApp({ config: {} });
      try {
        expect(app.config.get(['cache', 'redis'])).to.deep.eq(shipped.cache.redis);
      } finally {
        await app.dispose();
      }
    } finally {
      DI.uncache('__configurationSchema__');
      for (const schema of saved) DI.register(schema).asValue('__configurationSchema__');
    }
  });
});
