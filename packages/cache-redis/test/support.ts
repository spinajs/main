import { Singleton } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';
import { RedisCacheConnection, RedisCacheStore } from '../src/index.js';

export const HOUR = 3_600_000;

/** ioredis-mock keeps one keyspace and one set of channels per host:port, so every app gets a port of its own. */
@Singleton()
export class MockRedisCacheConnection extends RedisCacheConnection {
  public static port = 16_000;

  /** What createClient was called with since the last mockApp(). */
  public static created: [string | undefined, RedisOptions][] = [];

  protected createClient(url: string | undefined, options: RedisOptions): Redis {
    MockRedisCacheConnection.created.push([url, options]);
    return new RedisMock({ ...options, port: MockRedisCacheConnection.port });
  }
}

/** An app whose RedisCacheConnection talks to a fresh ioredis-mock keyspace; `cache` is merged over cache.*. */
export async function mockApp(cache: Record<string, unknown> = {}): Promise<TestApp> {
  MockRedisCacheConnection.port += 1;
  MockRedisCacheConnection.created = [];
  return createTestApp({
    config: { cache: { ttlJitter: 0, ...cache } },
    register: (container) => container.register(MockRedisCacheConnection).as(RedisCacheConnection),
  });
}

/** A store as a cache gets it; two of one app stand in for two processes on one Redis. */
export async function openStore(app: TestApp, maxTtlMs = HOUR): Promise<RedisCacheStore> {
  const store = await app.resolve(RedisCacheStore);
  await store.configure({ maxTtlMs });
  return store;
}

export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
