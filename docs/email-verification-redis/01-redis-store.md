# Redis store

`RedisEmailVerificationStore` implements `EmailVerificationStore` over one Redis connection of its own. Use it for a shared verdict cache and shared lists across app instances, with Redis expiring verdicts for you.

## How it works

1. Importing the package registers `RedisEmailVerificationStore` under the `EmailVerificationStore` token.
2. Set `emailVerification.store` to `'RedisEmailVerificationStore'`.
3. The store gets `RedisEmailVerificationConnection` injected. It opens one ioredis client with the options in `emailVerification.redis` and logs to the `email-verification` logger, one line per outage. It is a [`RedisConnection`](../redis/01-redis-connection.md). The schema fills `keyPrefix` with `ev:` when you do not set it.
4. `setVerdict()` writes JSON with a `PX` expiry; Redis removes it. A stored value that is not valid JSON, or has an unknown `result`, reads as a miss.
5. Every list write runs in a `MULTI` transaction that also does `INCR` on the version key. A transaction that is aborted, or has a failed command, throws.
6. `replaceSource()` builds the new set under a temporary key, in batches of 1000 domains, then runs one transaction: `RENAME` over the live key, `PERSIST`, `SADD` to the index, `INCR` the version. Readers see the old set or the new set. With no domains it deletes the key and the index member.
7. When the app stops, the connection sends `QUIT`, and disconnects after 1 second if that does not finish.

## Key layout

All keys sit under `keyPrefix` (default `ev:`).

| Key | Type | Meaning |
| --- | --- | --- |
| `verdict:<verifier>:<domain>` | string (JSON) | A cached verdict; expires by `PX` |
| `list:<kind>:<source>` | set | Domains of one list source |
| `lists` | set | Index of `<kind>:<source>` members. A source emptied by `removeEntries()` keeps its member |
| `internal:listVersion` | string | Counter bumped by `INCR` on every list write |
| `meta:<key>` | string | Sync state and other meta values |
| `list:<kind>:<source>:tmp:<uuid>` | set | Temporary build of a replace; expires after 1 hour, deleted on failure |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `emailVerification.store` | `string` | `'MemoryEmailVerificationStore'` | `'RedisEmailVerificationStore'` | Selects this store |
| `emailVerification.redis` | `RedisOptions` | `{ keyPrefix: 'ev:' }` | Any ioredis option, and `url` | Passed to `new Redis()`; what a `redis://` or `rediss://` `url` names wins over the option of the same name. The schema defaults `keyPrefix` to `ev:` |

```ts
export default {
  emailVerification: {
    store: 'RedisEmailVerificationStore',
    // Sentinel needs no code: ioredis reads it from the options.
    redis: { sentinels: [{ host: 'sentinel-1', port: 26379 }, { host: 'sentinel-2', port: 26379 }], name: 'cache', keyPrefix: 'shop:ev:' },
  },
};
```

## Important behaviour

- **No Redis Cluster.** Use a single node or Sentinel.
- A store failure is not fatal for checks: `EmailVerification` logs it and runs the verifier live.
- `loadLists()` reads each set with `SMEMBERS`. It is not one atomic snapshot across sources, but each source is consistent.
- `keyPrefix` isolates apps that share a Redis; give each app its own.
- Errors of the store and lines in the log hold no command arguments: no checked domain, stored value or Redis password. The class of the error stays, and so does the message, except where Redis repeats the arguments in it. See [Redis connection](../redis/01-redis-connection.md#important-behaviour).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Store | `EmailVerificationStore`, singleton, by class name | `RedisEmailVerificationStore` | Memory, ORM, DynamoDB | Subclass it, decorate with `@Injectable(EmailVerificationStore)` and set `emailVerification.store` to the subclass name. A method you add sends its commands with `this.Connection.run((client) => …)` or `this.Connection.transaction((multi) => …)`, which clean the errors. See [custom stores](../email-verification/07-custom-verifiers-and-stores.md#custom-emailverificationstore). |
| Connection | `RedisEmailVerificationConnection`, singleton | `new Redis()` with the options of `emailVerification.redis` | Your subclass | Override `clientOptions()` or `createClient(url, options)` and register with `DI.register(MyConnection).as(RedisEmailVerificationConnection)`. See [Options built in code](recipes/01-share-verdicts-and-lists-across-instances.md#variations). |

In 3.x `createClient()` and `clientOptions()` were methods of the store. A subclass of the store that still has one may compile, but nothing calls it: move it to a subclass of the connection.

## Related

- [Choosing a store](../email-verification/06-choosing-a-store.md)
- [Redis connection](../redis/01-redis-connection.md)
- [ioredis options](https://github.com/redis/ioredis#connect-to-redis)
