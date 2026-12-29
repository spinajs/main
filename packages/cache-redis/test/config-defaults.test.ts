import { expect } from 'chai';
import 'mocha';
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

  it('fills the defaults from the registration made at import', async () => {
    const app = await createTestApp({ config: {}, bootstrap: false });
    try {
      expect(app.config.get(['cache', 'redis'])).to.deep.eq(shipped.cache.redis);
    } finally {
      await app.dispose();
    }
  });
});
