# Keep sessions in Redis

Sessions held in memory are lost on restart and are not shared between instances. Point the session issuer at `RedisSessionStore` and every instance reads the same sessions, a restart signs nobody out, and an expired session frees its memory through the Redis TTL.

## When to use

- The app runs on more than one instance, or restarts must not sign users out.
- You already run Redis, or want sessions out of the main database.
- You need "sign out everywhere" and "signed-in devices" across instances.

To compare Redis with the database and DynamoDB stores, see [Session stores](../../authn-session/04-session-stores.md).

## What you need

- Packages: `@spinajs/session-provider-redis`, `@spinajs/authn-session`, `ioredis`
- One Redis server, or a Sentinel group. Redis Cluster is **not** supported.
- A config folder your app loads (see [Config files](../../configuration/03-config-files.md)).

## Steps

1. Install the packages:

```sh
npm install @spinajs/session-provider-redis @spinajs/authn-session ioredis
```

2. Import the package once, in the module that starts the app. The import registers `RedisSessionStore` under the `SessionProvider` token; it must run before the session issuer is first resolved.

```ts sample
import '@spinajs/session-provider-redis';
```

3. Select the store and give it a connection. `authn.session.redis` goes to `new Redis()` as is, so every ioredis option works there. Read the host and password from the environment:

```js
// config/authn.js
export default {
  authn: {
    session: {
      service: 'RedisSessionStore',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
      redis: {
        host: process.env.SESSION_REDIS_HOST,
        port: Number(process.env.SESSION_REDIS_PORT ?? 6379),
        password: process.env.SESSION_REDIS_PASSWORD,
        db: 1,
        keyPrefix: 'shop:',
      },
    },
  },
};
```

- `keyPrefix` goes in front of every key the store writes, scans and deletes. Give each app and each environment its own.
- `expiration` sets the session lifetime: here 30 idle minutes, at most 8 hours after login. The store writes the result as the key's TTL.

4. Sign in, then look at the keys. The ids in the key names are storage keys (the sha256 of the raw session id), never the id the cookie carries:

```sh
redis-cli -n 1 --scan --pattern 'shop:session:*'
# shop:session:3f1c...e9      the session row, JSON
# shop:session:subject:user:42  the set of session ids of user 42
redis-cli -n 1 PTTL shop:session:3f1c...e9
```

5. Read the sessions from code when you need them, for example for a "signed-in devices" page:

```ts sample
import { DI } from '@spinajs/di';
import { RedisSessionStore } from '@spinajs/session-provider-redis';

export interface Device {
  signedInAt: string | null;
  expiresAt: string | null;
}

export async function devicesOf(userUuid: string): Promise<Device[]> {
  const store = await DI.resolve(RedisSessionStore);
  const sessions = await store.listBySubject({ type: 'user', id: userUuid });
  return sessions.map((s) => ({ signedInAt: s.Creation.toISO(), expiresAt: s.Expiration?.toISO() ?? null }));
}
```

## How it works

- `DefaultSessionIssuer` picks its store by class name from `authn.session.service`. The store is a singleton, so `DI.resolve(RedisSessionStore)` returns the instance the issuer uses.
- The store opens its connection, `RedisSessionConnection`, when it is first resolved, and sends no command. The boot does not wait for Redis.
- `save` writes the session row, its `PEXPIREAT` and its index sets in one `MULTI`. `touch` renews a session through a compare-and-set Lua script, so a session deleted by a logout or a ban stays deleted.
- Whether a session is alive is decided in Node from its `Expiration`. The Redis TTL frees memory by the Redis clock, so keep that clock in sync: one that is ahead ends sessions early.

The key layout and every operation are on [Redis session store](../01-redis-session-store.md). The issuer side, with ids, rotation and states, is on [Issuing and restoring sessions](../../authn-session/01-issuing-and-restoring-sessions.md).

## Variations

- **TLS.** Add `tls: { servername: '<redis host name>' }` under `authn.session.redis`. It takes Node `tls.connect` options.
- **Redis Sentinel.** Replace `host` and `port` with the Sentinel nodes and the master name. ioredis finds the master and follows a failover:

  ```js
  redis: {
    sentinels: [{ host: process.env.SENTINEL_1_HOST, port: 26379 }, { host: process.env.SENTINEL_2_HOST, port: 26379 }],
    name: 'sessions',
    password: process.env.SESSION_REDIS_PASSWORD,
    keyPrefix: 'shop:',
  },
  ```

- **Fail fast while Redis is down.** A store call waits until ioredis gives up the command. Set the ioredis option `maxRetriesPerRequest` (for example `2`) in `authn.session.redis` to fail requests sooner. Set `commandTimeout` (milliseconds) too: without it a Redis that is connected and does not answer holds the request.
- **Another lifetime.** `AbsoluteExpiration` ends a session `ttl` minutes after login, `SlidingExpiration` after `ttl` idle minutes with no cap. See [Expiration strategies](../../authn-session/03-expiration-strategies.md).
- **A connection built in code.** A retry strategy needs a subclass of `RedisSessionConnection`; audit logging needs a subclass of the store that wraps the operations. See [Extending the Redis store](../03-extending-the-redis-store.md).
- **Sign a user out everywhere.** `store.deleteBySubject({ type: 'user', id }, { includeImpersonations: true })` ends every session of the user across all instances. See the [examples](../01-redis-session-store.md#examples) and [Revocation and the session list](../../authn-session/02-revocation-and-session-list.md).

## Pitfalls

- **Redis Cluster.** The store's `MULTI` spans keys in different hash slots and `SCAN` reads one node, so a Cluster does not work. Use one server or Sentinel.
- **An `allkeys-*` eviction policy.** Redis may then evict an index set, and a ban misses the sessions that set listed. Use `maxmemory-policy noeviction` on a server of its own. For one server with the cache see [One Redis for the cache and the sessions](../../cache-redis/README.md#one-redis-for-the-cache-and-the-sessions).
- **An empty `keyPrefix` in a shared database.** `truncate()` deletes every `session:*` key in the database, including keys another app wrote. Set a prefix or a dedicated `db`.
- **The store still is `MemorySessionStore`.** Without `authn.session.service`, the shipped default `MemorySessionStore` stays selected, and outside development and test the boot refuses it.
- **Importing the package too late.** The issuer picks its store once, when it is built. Import `@spinajs/session-provider-redis` before anything resolves the issuer.
- **Comparing `SessionId` with the cookie.** `listBySubject` returns storage keys. Never show them as cookie values or compare them with one.

## See also

- [Redis session store](../01-redis-session-store.md)
- [Extending the Redis store](../03-extending-the-redis-store.md)
- [Session stores](../../authn-session/04-session-stores.md)
- [Use different values per environment](../../configuration/recipes/02-values-per-environment.md)
- [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md)
- [Test session code without a Redis server](02-test-without-a-redis-server.md)
