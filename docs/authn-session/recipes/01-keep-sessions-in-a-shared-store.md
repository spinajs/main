# Keep sessions in a shared store

Out of the box, sessions live in `MemorySessionStore`: in the memory of one process, gone after a restart, invisible to a second instance. Outside development and test the boot refuses it. Name a shared store for production; the code that issues, lists and ends sessions stays the same, because it only talks to `SessionIssuer`.

## When to use

- The app runs on more than one instance, or behind a load balancer.
- Users must stay signed in across a restart or a deploy.
- A production boot fails with `MemorySessionStore keeps sessions in process memory, so they vanish on restart ...`.

## What you need

- Packages: `@spinajs/authn-session` and one store package:

| Store | Package | `authn.session.service` | Store keys | Notes |
| --- | --- | --- | --- | --- |
| `DbSessionStore` | [`@spinajs/session-provider-db`](../../session-provider-db/README.md) | `'DbSessionStore'` | `authn.session.db`, connection alias `session-provider-connection` | MySQL / MariaDB, PostgreSQL, SQLite through `@spinajs/orm`; table `user_sessions` from its migration |
| `RedisSessionStore` | [`@spinajs/session-provider-redis`](../../session-provider-redis/README.md) | `'RedisSessionStore'` | `authn.session.redis`, passed to `new Redis()` as is | One Redis server or a Sentinel group; not Redis Cluster |
| `DynamoDbSessionProvider` | [`@spinajs/session-provider-dynamodb`](../../session-provider-dynamodb/README.md) | `'DynamoDbSessionProvider'` | `authn.session.aws` | One DynamoDB item per session |

- An app env named in every deployment (`--env`, `APP_ENV` or `NODE_ENV`). See [Environments](../../configuration/02-environments.md).

## Steps

1. Install the store package, here Redis:

```sh
npm install @spinajs/session-provider-redis
```

2. Import it once in the app entry. The import registers `RedisSessionStore` as a `SessionProvider`; config can only pick a class that is registered.

```ts sample
import '@spinajs/authn-session';
import '@spinajs/session-provider-redis';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';

/** Support panel: the devices a customer is signed in on, from whichever store the config names. */
export async function signedInDevices(userUuid: string): Promise<number> {
  const sessions = await DI.resolve(SessionIssuer);
  const devices = await sessions.list({ type: 'user', id: userUuid });
  return devices.length;
}
```

3. Name the store in the production config file. Development and test keep the shipped `MemorySessionStore`, which they are allowed to use.

```js
// config/session.prod.js
export default {
  authn: {
    session: {
      service: 'RedisSessionStore',
      redis: { host: 'sessions.internal', port: 6379, password: process.env.REDIS_PASSWORD, keyPrefix: 'shop:' },
    },
  },
};
```

4. Start production with its env named: `APP_ENV=production node lib/index.js`. `config/session.prod.js` loads, and the boot check passes.

## How it works

- `DefaultSessionIssuer` injects its store with `@AutoinjectService('authn.session', SessionProvider)`: the registered class whose name is `authn.session.service`, built with the whole `authn.session` object as its options. That is how `authn.session.redis` reaches the Redis store.
- When `DefaultAuthnService` resolves, it calls the issuer's `checkConfiguration`, which asks the store. `MemorySessionStore` throws `InvalidOption` unless the app env is development or test, or `authn.session.allowMemoryStore` is `true`.
- Every store injects the same [expiration strategy](../03-expiration-strategies.md), so a session times out at the same moment whichever store holds it.
- The issuer hashes session ids before they reach the store: a store holds `sha256(rawId)`, never a value that works as a cookie.

See [Session stores](../04-session-stores.md) for the `SessionProvider` contract and how each call maps to the store.

## Variations

- **A single-process tool in production.** When losing every session on restart is acceptable, keep the memory store and allow it:

  ```js
  // config/session.prod.js
  export default {
    authn: { session: { service: 'MemorySessionStore', allowMemoryStore: true } },
  };
  ```

- **Start every test signed out.** Tests run on the memory store; empty it before each test:

  ```ts sample
  import { DI } from '@spinajs/di';
  import { MemorySessionStore } from '@spinajs/authn-session';

  /** Mocha `beforeEach` hook: no session of a previous test survives. */
  export async function clearSessions(): Promise<void> {
    const store = await DI.resolve(MemorySessionStore);
    await store.truncate();
  }
  ```

- **A store of your own.** Extend `SessionProvider`, register it with `@Injectable(SessionProvider)` and name its class in `authn.session.service`. See [Writing a session store](../05-writing-a-session-store.md), which also covers the conformance suites.

## Pitfalls

- **No env named.** Without `--env`, `APP_ENV` or `NODE_ENV`, the configuration falls back to development, but authn treats the deployment as production: the memory store and the public cookie secret fail the boot. Name the env everywhere.
- **The store package is not imported.** `authn.session.service` then names a class nobody registered, and resolving the issuer throws `ServiceNotFound`.
- **Switching stores signs everyone out.** Sessions are not copied between stores; the new store starts empty, and every user signs in again.
- **Writing rows yourself.** A row you `save` with a raw id, or without the issuer's facts entry, never restores. Issue sessions through `SessionIssuer` (or `AuthnService`), and end them through it.

## See also

- [Session stores](../04-session-stores.md)
- [Writing a session store](../05-writing-a-session-store.md)
- [Config-selected services](../../configuration/08-config-selected-services.md): how a class is picked by name
- [Use different values per environment](../../configuration/recipes/02-values-per-environment.md)
- [Set idle and absolute session timeouts](02-set-session-timeouts.md)
