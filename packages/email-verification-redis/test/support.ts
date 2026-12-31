import { Singleton } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import '@spinajs/email-verification/register-schema';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';
import { RedisEmailVerificationConnection } from '../src/index.js';

export const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] };

@Singleton()
class MockRedisEmailVerificationConnection extends RedisEmailVerificationConnection {
  protected createClient(_url: string | undefined, options: RedisOptions): Redis {
    return new RedisMock(options);
  }
}

/** An app whose store talks to ioredis-mock. */
export const mockApp = (): Promise<TestApp> =>
  createTestApp({
    config: { emailVerification: { enabled: true, store: 'RedisEmailVerificationStore' }, logger: SILENT },
    register: (container) => container.register(MockRedisEmailVerificationConnection).as(RedisEmailVerificationConnection),
  });

/** ioredis-mock instances share one keyspace per host:port, so this client sees the keys of the store. */
export const raw: Redis = new RedisMock();
