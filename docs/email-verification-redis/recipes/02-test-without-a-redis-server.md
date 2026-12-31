# Test against the Redis store without a Redis server

Unit and integration tests should exercise the real `RedisEmailVerificationStore` code, its keys, transactions and TTLs, without a Redis server on the build machine. Give the store a connection that builds an [ioredis-mock](https://github.com/stipsan/ioredis-mock) client, and assert on the keys with a second mock client.

## When to use

- Tests of signup or invite code that call `EmailVerification.check()` with the Redis store selected.
- You subclass the store (logging, metrics) and want proof that it still keeps the store contract.
- CI has no Redis service, or tests must not share one.

## What you need

- Packages: `@spinajs/email-verification-redis`, `@spinajs/testing`, and as dev dependencies `ioredis-mock`, `mocha` and `chai`
- `@spinajs/email-verification/testing` for the contract suite; it needs `mocha` and `chai` installed in the package that runs it.
- The test setup of [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md).

## Steps

1. Subclass `RedisEmailVerificationConnection` and override the protected `createClient()`. Pass `options` on, so the mock gets the same options as the real client, `keyPrefix` included.
2. Register the subclass as `RedisEmailVerificationConnection` in `register` of the test app, and list only the verifiers the test needs: `DnsVerifier` would query real DNS servers.
3. Keep a second `RedisMock` for assertions and clear it before each test. ioredis-mock instances that point at the same host and port share one keyspace, so this client sees the store's keys.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { EmailVerification } from '@spinajs/email-verification';
import { RedisEmailVerificationConnection, RedisEmailVerificationStore } from '@spinajs/email-verification-redis';
import { useTestApp } from '@spinajs/testing';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';

class MockConnection extends RedisEmailVerificationConnection {
  protected createClient(_url: string | undefined, options: RedisOptions): Redis {
    return new RedisMock(options);
  }
}

describe('signup email checks', () => {
  const app = useTestApp({
    config: {
      emailVerification: {
        enabled: true,
        store: 'RedisEmailVerificationStore',
        verifiers: [{ service: 'ListVerifier' }],
        redis: { keyPrefix: 'test:ev:' },
      },
    },
    register: (container) => container.register(MockConnection).as(RedisEmailVerificationConnection),
  });

  const redis = new RedisMock();
  beforeEach(() => redis.flushall());

  it('refuses a domain on the admin block list', async () => {
    const store = await app().resolve(RedisEmailVerificationStore);
    await store.upsertEntries([{ domain: 'throwaway.example', kind: 'block', source: 'admin' }]);

    const verification = await app().resolve(EmailVerification);
    expect(await verification.check('ann@throwaway.example')).to.deep.include({ allowed: false, reason: 'listed', source: 'list:admin' });
    expect(await verification.check('ann@mail.throwaway.example')).to.deep.include({ allowed: false });
    expect(await redis.smembers('test:ev:list:block:admin')).to.deep.equal(['throwaway.example']);
  });

  it('caches a verdict under the prefix with a TTL', async () => {
    const store = await app().resolve(RedisEmailVerificationStore);
    await store.setVerdict('dns', 'example.com', { result: 'refuse', reason: 'null_mx', checkedAt: Date.now() }, 60);

    expect(await redis.pttl('test:ev:verdict:dns:example.com')).to.be.within(1, 60_000);
    expect(await store.getVerdict('dns', 'example.com')).to.deep.include({ result: 'refuse', reason: 'null_mx' });
  });
});
```

The first test writes the entry before it resolves `EmailVerification`: `ListVerifier` loads the lists when it is resolved, and after that only every `lists.refreshSeconds`.

## How it works

- `createClient()` is the one place the connection builds its client, and it gets the options of `emailVerification.redis`, where the schema has filled `keyPrefix` with `ev:` if you set none. Everything else in the connection and the store runs unchanged against the mock.
- The registration in `register` is newer than the one of the package, so the store gets `MockConnection` injected.
- `useTestApp` boots a fresh app before each test and disposes it after, which closes the mock client. The mock's data outlives the app, so `flushall()` keeps tests apart.

See [Redis store](../01-redis-store.md#key-layout) for the keys you can assert on.

## Variations

- **Run the store contract.** `storeContract` from `@spinajs/email-verification/testing` is the mocha suite every shipped store passes: verdict round trips and TTL expiry, upsert and remove, an atomic `replaceSource` of 20 000 domains, `listVersion` and meta values. Run it against your own subclass; `makeStore` must return an empty store on each call.

```ts sample
import 'mocha';
import { Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import type { ListKind } from '@spinajs/email-verification';
import { storeContract } from '@spinajs/email-verification/testing';
import { RedisEmailVerificationConnection, RedisEmailVerificationStore } from '@spinajs/email-verification-redis';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';

@Injectable(EmailVerificationStore)
export class AuditedRedisStore extends RedisEmailVerificationStore {
  public readonly Replaced: string[] = [];

  public async replaceSource(source: string, kind: ListKind, domains: readonly string[]): Promise<void> {
    await super.replaceSource(source, kind, domains);
    this.Replaced.push(`${kind}/${source}: ${domains.length}`);
  }
}

class MockConnection extends RedisEmailVerificationConnection {
  protected createClient(_url: string | undefined, options: RedisOptions): Redis {
    return new RedisMock(options);
  }
}

let app: TestApp | undefined;

storeContract(
  'AuditedRedisStore',
  async () => {
    app ??= await createTestApp({
      config: { emailVerification: { enabled: true, store: 'AuditedRedisStore', redis: { keyPrefix: 'test:ev:' } } },
      register: (container) => container.register(MockConnection).as(RedisEmailVerificationConnection),
    });
    await new RedisMock().flushall();
    return app.resolve(AuditedRedisStore);
  },
  {
    dispose: async () => {
      await app?.dispose();
      app = undefined;
    },
  },
);
```

- **A real Redis in a separate tier.** The mock does not reproduce server behaviour such as eviction or Sentinel failover. Keep a small integration suite against a real server for those, and leave the rest on the mock.

## Pitfalls

- **Forgetting `flushall()`.** The mock keyspace lives as long as the process, so lists and verdicts of one test reach the next even though each test gets a fresh app.
- **A mock with another host or port.** Mock clients share data per host and port. A `host` or `port` in the test's `emailVerification.redis` must be repeated in the assertion client, `new RedisMock({ host, port })`.
- **Keys without the prefix.** The assertion client has no `keyPrefix`, so name keys in full: `test:ev:verdict:dns:example.com`, not `verdict:dns:example.com`.

## See also

- [Redis store](../01-redis-store.md)
- [Custom verifiers and stores](../../email-verification/07-custom-verifiers-and-stores.md#run-the-contract-tests)
- [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)
- [Share verdicts and domain lists across app instances with Redis](01-share-verdicts-and-lists-across-instances.md)
