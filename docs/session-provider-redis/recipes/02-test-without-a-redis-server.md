# Test session code without a Redis server

Code that lists or revokes sessions through `RedisSessionStore` needs a Redis to run against. Give the store an in-memory client from `ioredis-mock` in your tests: the real store code runs, with its `MULTI`s, Lua script and index sets, and no server or container has to be up.

## When to use

- Unit tests of code that calls `RedisSessionStore` directly: a "sign out everywhere" action, a "signed-in devices" page, an admin ban.
- Tests of a subclass of `RedisSessionStore` (audit logging, metrics).
- CI that has no Redis service.

When a test only needs some `SessionIssuer` and does not care where sessions are kept, use `MemorySessionIssuer` from `@spinajs/authn-testing` instead (see [Fakes](../../authn-testing/01-fakes.md)).

## What you need

- Packages: `@spinajs/session-provider-redis`, `@spinajs/authn-session`, and as dev dependencies `@spinajs/testing`, `ioredis-mock` and `@types/ioredis-mock`
- mocha, for `useTestApp` (see [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md))

## Steps

1. Subclass `RedisSessionStore` in your test and override `createClient()` to return an `ioredis-mock` client. The mock takes the same options, so `keyPrefix` still applies.
2. Boot a test app with `useTestApp`. Its `config` is the whole configuration: give the store an expiration strategy, and route the logs to a `BlackHoleTarget`.
3. In `register`, register the subclass as `RedisSessionStore`. Code that calls `DI.resolve(RedisSessionStore)` now gets the in-memory store.
4. Empty the store in `beforeEach` with `truncate()`. `ioredis-mock` clients share their data within the process, so keys outlive the test app.
5. Save the sessions the test needs with `save(new UserSession(...))`, call your code, and assert on the store.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { UserSession } from '@spinajs/authn-session';
import { RedisSessionStore } from '@spinajs/session-provider-redis';
import { useTestApp } from '@spinajs/testing';
import type { Redis } from 'ioredis';
import RedisMock from 'ioredis-mock';

/** The code under test: ends every session of a user, and the ones they started while impersonating. */
export async function signOutEverywhere(userUuid: string): Promise<number> {
  const store = await DI.resolve(RedisSessionStore);
  return store.deleteBySubject({ type: 'user', id: userUuid }, { includeImpersonations: true });
}

class InMemoryRedisSessionStore extends RedisSessionStore {
  protected createClient(): Redis {
    return new RedisMock(this.RedisConfig ?? {});
  }
}

describe('signOutEverywhere', () => {
  const app = useTestApp({
    config: {
      authn: {
        session: {
          service: 'RedisSessionStore',
          expiration: { service: 'SlidingExpiration', ttl: 60 },
          redis: { keyPrefix: 'test:' },
        },
      },
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    },
    register: (container) => container.register(InMemoryRedisSessionStore).as(RedisSessionStore),
  });

  beforeEach(async () => {
    await (await app().resolve(RedisSessionStore)).truncate();
  });

  it('ends the user sessions and the impersonations they started', async () => {
    const store = await app().resolve(RedisSessionStore);
    const ann = { type: 'user', id: 'ann' };
    const bob = { type: 'user', id: 'bob' };
    await store.save(new UserSession({ SessionId: 'ann-laptop', Subject: ann }));
    await store.save(new UserSession({ SessionId: 'ann-phone', Subject: ann }));
    await store.save(new UserSession({ SessionId: 'ann-as-bob', Subject: bob, Impersonator: ann }));
    await store.save(new UserSession({ SessionId: 'bob-laptop', Subject: bob }));

    expect(await signOutEverywhere('ann')).to.equal(3);
    expect(await store.restore('ann-laptop')).to.equal(null);
    expect((await store.listBySubject(bob)).map((s) => s.SessionId)).to.deep.equal(['bob-laptop']);
  });
});
```

## How it works

- `createClient()` is the one place the store builds its connection. `resolve()` calls it once and every operation then uses `this.Client`, so the override swaps the backend and keeps the store logic.
- `RedisSessionStore` is registered by its import with `@Injectable(SessionProvider)`. The registration in `register` is newer, so resolving `RedisSessionStore` builds the subclass. `useTestApp` restores the container after each test, and the next test starts from a new instance.
- `save` gives a session without an `Expiration` its first expiration from the configured strategy, here `SlidingExpiration` with 60 minutes.
- `truncate()` deletes only the keys under the store's patterns and `keyPrefix`. It never runs `FLUSHDB`.

See [Extending the Redis store](../03-extending-the-redis-store.md#redis-connection-createclient) for the `createClient()` hook and [Redis session store](../01-redis-session-store.md) for what each operation writes.

## Variations

- **Through the session issuer.** Register the subclass as `SessionProvider` (`container.register(InMemoryRedisSessionStore).as(SessionProvider)`), set `authn.session.service` to `'InMemoryRedisSessionStore'`, and resolve `SessionIssuer` from `@spinajs/authn/contracts`. `issue`, `restore` and `revokeAll` then run on the in-memory Redis.
- **Look at the raw keys.** A second `new RedisMock()` without `keyPrefix` sees the same data. Read `test:session:<id>` or `SMEMBERS test:session:subject:user:ann` to check what the store wrote.
- **Check a store subclass against the contract.** `runSessionIssuerConformance` from `@spinajs/authn-testing` runs the session rules (A07, A08, A09, A34) against an issuer over your store. This package runs it over `ioredis-mock`. See [Conformance suites](../../authn-testing/03-conformance-suites.md).

## Pitfalls

- **Forgetting `truncate()`.** Sessions saved in one test are still in the mock in the next one, even after `useTestApp` restored the container.
- **No expiration strategy in `config`.** `useTestApp` reads no config files, so the shipped `SlidingCappedExpiration` default is missing. Set `authn.session.expiration.service` yourself.
- **Asserting on Redis TTLs.** The store judges expiry in Node from `Expiration`. To test expiry, save a session whose `Expiration` is in the past and expect `restore` to return `null`, instead of waiting for a TTL.
- **Trusting the mock for production limits.** `ioredis-mock` does not reproduce eviction, Sentinel failover or network errors. Keep one test against a real Redis in your integration tier for those.

## See also

- [Keep sessions in Redis](01-keep-sessions-in-redis.md)
- [Extending the Redis store](../03-extending-the-redis-store.md)
- [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)
- [Fakes](../../authn-testing/01-fakes.md)
