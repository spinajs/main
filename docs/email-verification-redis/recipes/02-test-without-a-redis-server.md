# Test against the Redis store without a Redis server

Unit and integration tests should exercise the real `RedisEmailVerificationStore` code, its keys, transactions and TTLs, without a Redis server on the build machine. Subclass the store so it builds an [ioredis-mock](https://github.com/stipsan/ioredis-mock) client, select the subclass in the test configuration, and assert on the keys with a second mock client.

## When to use

- Tests of signup or invite code that call `EmailVerification.check()` with the Redis store selected.
- You subclass the store (logging, metrics, other client options) and want proof that it still keeps the store contract.
- CI has no Redis service, or tests must not share one.

## What you need

- Packages: `@spinajs/email-verification-redis`, `@spinajs/testing`, and as dev dependencies `ioredis-mock`, `mocha` and `chai`
- `@spinajs/email-verification/testing` for the contract suite; it needs `mocha` and `chai` installed in the package that runs it.
- The test setup of [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md).

## Steps

1. Subclass the store and override the protected `createClient()`. Pass `this.clientOptions()`, so the mock gets the same options as the real client, `keyPrefix` included.
2. Name the subclass in `emailVerification.store` of the test configuration, and list only the verifiers the test needs: `DnsVerifier` would query real DNS servers.
3. Keep a second `RedisMock` for assertions and clear it before each test. ioredis-mock instances that point at the same host and port share one keyspace, so this client sees the store's keys.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Injectable } from '@spinajs/di';
import { EmailVerification, EmailVerificationStore } from '@spinajs/email-verification';
import { RedisEmailVerificationStore } from '@spinajs/email-verification-redis';
import { useTestApp } from '@spinajs/testing';
import type { Redis } from 'ioredis';
import RedisMock from 'ioredis-mock';

@Injectable(EmailVerificationStore)
export class MockRedisEmailVerificationStore extends RedisEmailVerificationStore {
  protected createClient(): Redis {
    return new RedisMock(this.clientOptions());
  }
}

describe('signup email checks', () => {
  const app = useTestApp({
    config: {
      emailVerification: {
        enabled: true,
        store: 'MockRedisEmailVerificationStore',
        verifiers: [{ service: 'ListVerifier' }],
        redis: { keyPrefix: 'test:ev:' },
      },
    },
  });

  const redis = new RedisMock();
  beforeEach(() => redis.flushall());

  it('refuses a domain on the admin block list', async () => {
    const store = await app().resolve(MockRedisEmailVerificationStore);
    await store.upsertEntries([{ domain: 'throwaway.example', kind: 'block', source: 'admin' }]);

    const verification = await app().resolve(EmailVerification);
    expect(await verification.check('ann@throwaway.example')).to.deep.include({ allowed: false, reason: 'listed', source: 'list:admin' });
    expect(await verification.check('ann@mail.throwaway.example')).to.deep.include({ allowed: false });
    expect(await redis.smembers('test:ev:list:block:admin')).to.deep.equal(['throwaway.example']);
  });

  it('caches a verdict under the prefix with a TTL', async () => {
    const store = await app().resolve(MockRedisEmailVerificationStore);
    await store.setVerdict('dns', 'example.com', { result: 'refuse', reason: 'null_mx', checkedAt: Date.now() }, 60);

    expect(await redis.pttl('test:ev:verdict:dns:example.com')).to.be.within(1, 60_000);
    expect(await store.getVerdict('dns', 'example.com')).to.deep.include({ result: 'refuse', reason: 'null_mx' });
  });
});
```

The first test writes the entry before it resolves `EmailVerification`: `ListVerifier` loads the lists when it is resolved, and after that only every `lists.refreshSeconds`.

## How it works

- `RedisEmailVerificationStore.resolve()` calls `createClient()`, which by default returns `new Redis(this.clientOptions())`. `clientOptions()` returns a copy of `emailVerification.redis`, where the schema has filled `keyPrefix` with `ev:` if you set none. Everything else in the store runs unchanged against the mock.
- `@Injectable(EmailVerificationStore)` registers the subclass under the store token, and `EmailVerification` and `ListVerifier` pick it by the class name in `emailVerification.store`.
- `useTestApp` boots a fresh app before each test and disposes it after, which calls the store's `dispose()` and closes the mock client. The mock's data outlives the app, so `flushall()` keeps tests apart.

See [Redis store](../01-redis-store.md#key-layout) for the keys you can assert on.

## Variations

- **Run the store contract.** `storeContract` from `@spinajs/email-verification/testing` is the mocha suite every shipped store passes: verdict round trips and TTL expiry, upsert and remove, an atomic `replaceSource` of 20 000 domains, `listVersion` and meta values. Run it against your own subclass; `makeStore` must return an empty store on each call.

```ts sample
import 'mocha';
import { Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import type { ListKind } from '@spinajs/email-verification';
import { storeContract } from '@spinajs/email-verification/testing';
import { RedisEmailVerificationStore } from '@spinajs/email-verification-redis';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import type { Redis } from 'ioredis';
import RedisMock from 'ioredis-mock';

@Injectable(EmailVerificationStore)
export class AuditedRedisStore extends RedisEmailVerificationStore {
  public readonly Replaced: string[] = [];

  public async replaceSource(source: string, kind: ListKind, domains: readonly string[]): Promise<void> {
    await super.replaceSource(source, kind, domains);
    this.Replaced.push(`${kind}/${source}: ${domains.length}`);
  }

  protected createClient(): Redis {
    return new RedisMock(this.clientOptions());
  }
}

let app: TestApp | undefined;

storeContract(
  'AuditedRedisStore',
  async () => {
    app ??= await createTestApp({
      config: { emailVerification: { enabled: true, store: 'AuditedRedisStore', redis: { keyPrefix: 'test:ev:' } } },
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

The sample puts the mock in `AuditedRedisStore` itself to stay short. In a project, keep the production class free of it: in the test, extend it (`class TestAuditedRedisStore extends AuditedRedisStore`), decorate that with `@Injectable(EmailVerificationStore)`, override `createClient()` there and select it by name.

- **A real Redis in a separate tier.** The mock does not reproduce server behaviour such as eviction or Sentinel failover. Keep a small integration suite against a real server for those, and leave the rest on the mock.

## Pitfalls

- **Patching `RedisEmailVerificationStore.prototype.createClient` instead of subclassing** changes the store for every test in the mocha process, including suites that expect a real server. A subclass changes nothing outside the tests that select it.
- **Forgetting `flushall()`.** The mock keyspace lives as long as the process, so lists and verdicts of one test reach the next even though each test gets a fresh app.
- **A mock with another host or port.** Mock clients share data per host and port. A `host` or `port` in the test's `emailVerification.redis` must be repeated in the assertion client, `new RedisMock({ host, port })`.
- **Keys without the prefix.** The assertion client has no `keyPrefix`, so name keys in full: `test:ev:verdict:dns:example.com`, not `verdict:dns:example.com`.

## See also

- [Redis store](../01-redis-store.md)
- [Custom verifiers and stores](../../email-verification/07-custom-verifiers-and-stores.md#run-the-contract-tests)
- [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)
- [Share verdicts and domain lists across app instances with Redis](01-share-verdicts-and-lists-across-instances.md)
