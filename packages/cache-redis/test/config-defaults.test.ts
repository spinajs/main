import { expect } from 'chai';
import 'mocha';
import { configurationViolations, createTestApp } from '@spinajs/testing';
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

  const violations = (redis: Record<string, unknown>): Promise<string[]> => configurationViolations({ schemas: [CACHE_REDIS_CONFIGURATION_SCHEMA], config: { cache: { redis } } });

  for (const [key, value] of [
    // A secret reference stays in the configuration as this text when nobody registered its protocol.
    ['url', 'aws-secrets://prod/redis'],
    ['url', 'cache.example:6379'],
    ['password', 'aws-secrets://prod/redis#password'],
  ] as const) {
    it(`refuses ${key}: ${JSON.stringify(value)}`, async () => {
      expect(await violations({ [key]: value })).to.deep.eq([`cache.redis.${key}`]);
    });
  }

  it('accepts a URL, a Unix socket and options of ioredis it does not name', async () => {
    expect(await violations({ url: 'rediss://user:pass@cache.example:6380/2', tls: { servername: 'cache.example' } })).to.deep.eq([]);
    expect(await violations({ path: '/run/redis.sock', username: 'app', password: 'pass', db: 2 })).to.deep.eq([]);
    expect(await violations({ sentinels: [{ host: 'sentinel.example', port: 26_379 }], name: 'main' })).to.deep.eq([]);
  });

  it('keeps a password that holds :// further on', async () => {
    expect(await violations({ password: 'a+b/c=://d' })).to.deep.eq([]);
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
