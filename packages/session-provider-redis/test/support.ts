import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { AbsoluteExpiration, DefaultSessionIssuer, SessionExpirationProvider, SessionProvider, SlidingCappedExpiration, SlidingExpiration } from '@spinajs/authn-session';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';
import _ from 'lodash';
import { RedisSessionConnection, RedisSessionStore } from '../src/index.js';

let sessionOverrides: Record<string, unknown> = {};

export class RedisSessionTestConfiguration extends FrameworkConfiguration {
  protected onLoad(): IConfigLike {
    return _.merge(
      {
        authn: {
          session: {
            service: 'RedisSessionStore',
            expiration: { service: 'SlidingExpiration', ttl: 60 },
            redis: {},
          },
        },
        logger: {
          targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
          rules: [{ name: '*', level: 'trace', target: 'Empty' }],
        },
      },
      { authn: { session: sessionOverrides } },
    );
  }
}

/** ioredis-mock instances share one keyspace per host:port, so the store's client and rawClient() see the same keys. */
class MockSessionConnection extends RedisSessionConnection {
  protected createClient(_url: string | undefined, options: RedisOptions): Redis {
    return new RedisMock(options) as unknown as Redis;
  }
}

/** Types these tests resolve; uncached between boots instead of a blanket DI.clearCache(). */
const OWNED_TYPES: unknown[] = [Configuration, RedisSessionTestConfiguration, SessionProvider, RedisSessionStore, RedisSessionConnection, MockSessionConnection, SessionExpirationProvider, AbsoluteExpiration, SlidingExpiration, SlidingCappedExpiration, DefaultSessionIssuer, SessionIssuer];

let registered = false;
let current: RedisSessionConnection | undefined;

async function shutdown(): Promise<void> {
  if (current) {
    await current.dispose();
    current = undefined;
  }
  for (const t of OWNED_TYPES) {
    DI.uncache(t as never);
  }
}

/** The store over the shared ioredis-mock keyspace; `session` is merged over `authn.session`. */
export async function bootStore(session: Record<string, unknown> = {}): Promise<RedisSessionStore> {
  await shutdown();
  if (!registered) {
    // The configuration loader reads every @spinajs package's config; without this it tries their CommonJS builds.
    DI.register(RedisSessionTestConfiguration).as(Configuration);
    DI.register(MockSessionConnection).as(RedisSessionConnection);
    registered = true;
  }

  sessionOverrides = session;
  await DI.resolve(Configuration);
  current = await DI.resolve(RedisSessionConnection);
  return DI.resolve(RedisSessionStore);
}

export const disposeStore = shutdown;

/** A client without key prefix over the same keyspace, to read and write keys as they are stored. */
export const rawClient = (): Redis => new RedisMock() as unknown as Redis;

/** Every session key in the keyspace (index sets left out), live or not yet evicted. */
export async function storedKeys(): Promise<string[]> {
  const client = rawClient();
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await client.scan(cursor, 'MATCH', 'session:*', 'COUNT', 100);
    cursor = next;
    keys.push(...batch.map((k) => k.slice('session:'.length)).filter((id) => !id.includes(':')));
  } while (cursor !== '0');
  return keys;
}
