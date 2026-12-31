# Share verdicts and domain lists across app instances with Redis

Every instance of your app, and the `spinajs` CLI, should see the same block lists and reuse the same cached DNS and RDAP answers. Point `@spinajs/email-verification` at `RedisEmailVerificationStore`: lists live in Redis sets, verdicts in keys that Redis expires on its own, and a list edit reaches every instance within seconds.

## When to use

- The app runs on more than one node or process, and one node's DNS answer should spare the others the lookup.
- Operators block or allow domains with `npx spinajs email-verification:block` and the running app must see it.
- You already run Redis or Valkey, as one server or behind Sentinel.

## What you need

- Packages: `@spinajs/email-verification`, `@spinajs/email-verification-redis`, `ioredis`
- A Redis or Valkey server, or a Sentinel group. Redis Cluster is not supported.
- A config module in your app's config directory, see [Environments](../../configuration/02-environments.md) for where config files load from.

## Steps

1. Install the packages.

```sh
npm install @spinajs/email-verification @spinajs/email-verification-redis ioredis
```

2. Select the store in a config module that also imports the package. Both the app and the `spinajs` CLI load config modules, so both register the store. Give the app its own `keyPrefix`.

```ts sample
// config/email-verification.ts in your app, built to email-verification.js
import '@spinajs/email-verification-redis';

const config = {
  emailVerification: {
    enabled: true,
    store: 'RedisEmailVerificationStore',
    redis: {
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT ?? 6379),
      password: process.env.REDIS_PASSWORD,
      keyPrefix: 'shop:ev:',
    },
  },
};

export default config;
```

`emailVerification.redis` is passed to `new Redis()` as ioredis options. Without `keyPrefix` the schema sets `ev:`.

3. Fill the lists. The first sync is not automatic. Run it once by hand, then keep it running: import `@spinajs/email-verification/scheduler` at boot (with `@spinajs/scheduler` installed), or run the same command from cron.

```sh
npx spinajs email-verification:sync
npx spinajs email-verification:block throwaway.example
```

The sync writes each source with one atomic replace. The `block` entry goes to the `admin` source, which a sync never touches.

4. Check addresses in your code as usual. Nothing in the calling code names the store.

```ts sample
import { DI } from '@spinajs/di';
import { EmailVerification } from '@spinajs/email-verification';

export async function assertSignupEmail(email: string): Promise<void> {
  const verification = await DI.resolve(EmailVerification);
  const result = await verification.check(email);
  if (!result.allowed) throw new Error(result.code);
}
```

5. Look at what the store wrote. Every key sits under your prefix, and only verdicts carry a TTL.

```sh
redis-cli --scan --pattern 'shop:ev:*'
# shop:ev:lists
# shop:ev:list:block:admin
# shop:ev:list:block:disposable-email-domains
# shop:ev:internal:listVersion
# shop:ev:meta:...
# shop:ev:verdict:dns:example.com
redis-cli pttl shop:ev:verdict:dns:example.com
```

## How it works

- `RedisEmailVerificationConnection` opens one ioredis client with the options in `emailVerification.redis`, where the schema has filled `keyPrefix`. When the app stops it sends `QUIT`, and disconnects after 1 second if that does not finish.
- A cacheable verifier's answer is cached for `verifier.ttlFor(verdict)` seconds: `dns.ttl.positive` / `dns.ttl.negative`, `rdap.ttl.*`, or a provider's `ttlSeconds`. `setVerdict()` writes it with `PX`, so Redis deletes it; no cleanup job runs. Each process also keeps it in its LRU for at most `lru.ttlSeconds`.
- Each list source is a set, `list:<kind>:<source>`. Every list write runs in a `MULTI` transaction that also increments `internal:listVersion`. `ListVerifier` in every process compares that version every `lists.refreshSeconds` (30 by default) and reloads when it changed.
- `replaceSource()` loads the new domains into a temporary set in batches of 1000, then renames it over the live set in one transaction, so a reader sees the old list or the new one.
- Each store call is capped at `emailVerification.timeoutMs`. A failed or slow store is logged and checks go on: a verdict read counts as a miss and the verifier runs live, and `ListVerifier` keeps the lists it loaded last.

The full key table and the error redaction rules are in [Redis store](../01-redis-store.md).

## Variations

- **Sentinel.** Pass the ioredis Sentinel options; the store needs no code for it.

  ```ts
  redis: {
    sentinels: [{ host: 'sentinel-1', port: 26379 }, { host: 'sentinel-2', port: 26379 }, { host: 'sentinel-3', port: 26379 }],
    name: 'primary',
    password: process.env.REDIS_PASSWORD,
    sentinelPassword: process.env.REDIS_SENTINEL_PASSWORD,
    keyPrefix: 'shop:ev:',
  },
  ```

- **TLS or another logical database.** Any ioredis option works, for example `tls: {}` or `db: 2`. `url: process.env.REDIS_URL` takes the connection as one `redis://` or `rediss://` URL.
- **Options built in code.** Subclass `RedisEmailVerificationConnection` and override `clientOptions()`, here to add a `retryStrategy` function. Import the module from the config module as well, so the CLI registers it too. `store` stays `'RedisEmailVerificationStore'`.

```ts sample
import { DI, Injectable, Singleton } from '@spinajs/di';
import { RedisEmailVerificationConnection } from '@spinajs/email-verification-redis';
import type { RedisConnectionOptions } from '@spinajs/redis';

@Singleton()
@Injectable()
export class ShopEmailVerificationConnection extends RedisEmailVerificationConnection {
  protected clientOptions(): RedisConnectionOptions {
    return { ...super.clientOptions(), retryStrategy: (times) => Math.min(times * 200, 5000) };
  }
}

DI.register(ShopEmailVerificationConnection).as(RedisEmailVerificationConnection);
```

- **A client you build yourself.** Override `createClient(url, options)` of the connection instead; the [next recipe](02-test-without-a-redis-server.md) uses it for a mock.

## Pitfalls

- **Redis Cluster fails.** The store's transactions and `RENAME` touch several keys in one call, which Cluster refuses across slots. Use one server or Sentinel.
- **An `allkeys-*` eviction policy can drop a list.** Under memory pressure Redis may then evict a list set or a `meta:` key, not only verdicts. Use `noeviction` or a `volatile-*` policy, so only keys with a TTL (verdicts and temporary sets) can be evicted. To refill an evicted list, delete `meta:sync:<source>:origin` under your prefix and sync again; otherwise the sync answers `unchanged`.
- **Two apps with one prefix share everything.** Apps that sync different list sources, or configure different verifier TTLs, need different `keyPrefix` values. Instances of one app share a prefix on purpose.
- **Settings in a `FrameworkConfiguration` subclass stay out of the CLI.** The CLI does not load your app's entry module, so `email-verification:*` commands would not find the store. Keep these keys and the import in a config module, as in step 2. See [The store package in the CLI process](../../email-verification/05-cli.md#the-store-package-in-the-cli-process).
- **`block-mx` edits wait for the `dns` verdict.** A new `block-mx` entry reaches an already checked domain only when its cached `dns` verdict expires (`dns.ttl.positive`, 24 h by default). To apply it sooner, delete `verdict:dns:<domain>` under your prefix; each process may still answer from its LRU for up to `lru.ttlSeconds` (300 by default).

## See also

- [Redis store](../01-redis-store.md)
- [Choosing a store](../../email-verification/06-choosing-a-store.md)
- [Domain lists and sync](../../email-verification/04-domain-lists-and-sync.md)
- [Configuration](../../email-verification/02-configuration.md)
- [Test against the Redis store without a Redis server](02-test-without-a-redis-server.md)
