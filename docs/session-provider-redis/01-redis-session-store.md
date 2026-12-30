# Redis session store

`RedisSessionStore` keeps sessions in Redis. Use it when several application instances share sessions and you want expired sessions to free their memory on their own, through the Redis TTL.

## How it works

### Selection and connection, at boot

1. Importing `@spinajs/session-provider-redis` runs `@Injectable(SessionProvider)` on `RedisSessionStore`. It is registered under the `SessionProvider` token and as itself.
2. `DefaultSessionIssuer` (from `@spinajs/authn-session`) declares `@AutoinjectService('authn.session', SessionProvider) Store`. When the issuer is built, the DI container reads `authn.session.service` and picks the registered `SessionProvider` whose class name equals that value.
3. The container builds `RedisSessionStore` once (singleton), with its connection: `RedisSessionConnection`, a [`RedisConnection`](../redis/01-redis-connection.md) that opens ioredis from `authn.session.redis` (the schema makes an unset section `{}`) and writes one line to the `redis-session-store` logger per outage. It sends no command, so the boot does not wait for Redis.
4. When the container is disposed, the connection sends `QUIT`, so commands already sent finish first, and closes after one second at the latest.

### Save, `save(session)`

1. When `session.Expiration` is `undefined`, `SessionProvider.applyInitialExpiration()` asks the configured `SessionExpirationProvider` for the initial expiration. A `pending` session without an expiration throws `InvalidOperation`: the issuer must set it from `authn.session.pendingTtlSeconds`.
2. `GET session:<SessionId>` reads the previous row, so the store knows which index sets it was in.
3. `SRANDMEMBER` takes up to 10 random ids from each index set of the session, all sets in one round trip, and one `MGET` reads their rows. An id whose row is gone is **dead**: its session ended by expiry.
4. One `MULTI` writes:
   - `SET session:<SessionId>` with the [stored JSON](#session-key);
   - `PEXPIREAT` at `Expiration`, or `PERSIST` for a session that never expires;
   - `SADD` to `session:subject:<principalKey>` and, for a session that has one, to the set of its `Impersonator`, `ExternalKey` and `Tenant` (see [Schema](#schema));
   - `SREM` from the sets of the previous row that the new row is no longer in (a changed `Subject`, for example), and `SREM` of the dead ids.
5. A failed command in the `MULTI` throws its error.

### Restore, `restore(sessionId)`

1. `GET session:<sessionId>`. No key returns `null`.
2. `toSession()` parses the JSON. A value that is not a JSON object returns `null` with a warning.
3. [`StoredSessionReader`](../authn-session/05-writing-a-session-store.md#damaged-rows) of `@spinajs/authn-session` builds the session from the fields, for this store as for the others. A value without a readable `Subject` returns `null`. Any other field that cannot be [read](#session-key) makes the session count as expired, with one warning that names the subject and the fields.
4. An expired session (`Expiration <= now`) returns `null`. The row stays: Redis removes the key at its TTL.

### Touch, `touch(session, only?)`

`touch` renews the STORED row: the caller's `session` supplies only `Data`, or with `only` the one entry of `Data` it names (and the `SessionId` and `State` the row is matched on). Its `Expiration` and `Creation` are never read, so a view with a later or earlier `Expiration`, or a moved `Creation`, cannot change when the session ends. To set an expiration on purpose, `save` the session; to end it, revoke it (`SessionIssuer.revoke`).

1. `GET session:<SessionId>` reads the row. The touch stops and returns `false` when the key is gone, the value is not a JSON object, its stored `State` differs from `session.State`, or it is expired. A row with a field that cannot be read counts as expired.
2. `SessionProvider.applyRenewedExpiration()` computes the new expiration from the row read in step 1, with `Data` from `session`. With `only`, `Data` is the stored one plus that entry of `session`, so an entry another request stored meanwhile stays. The issuer always passes `only`. A `pending` row keeps its stored expiration.
3. The store builds the next value from the stored JSON, replacing only `Expiration` and `Data`. A `pending` row replaces only `Data`: it keeps the stored `Expiration` whatever `session.Expiration` holds (absent, later or earlier), so a pending session is never extended and never loses its expiry. To end a pending session early, delete it (`SessionIssuer.revoke`).
4. A Lua script (`EVAL`) compares the key with the value read in step 1 and, only when it is unchanged, writes the next value and its `PEXPIREAT` (or `PERSIST`). For a `pending` row the `PEXPIREAT` is the stored instant read in step 1, so the key keeps its expiry.
5. A lost write (the key changed in between, for example by a concurrent `save`) goes back to step 1 and renews from the new row, 10 rounds in all. With `only`, the touch stops and returns `false` when that entry is no longer the one the first round read: the other write of it counts as the later one. The tenth lost write throws `Error('Another write of the session came first 10 times in a row')`, and nothing is stored. The loop is `renewStored()` of `SessionProvider`, the same for every store.
6. It returns `true` when the written expiration differs from the stored one, `false` when it is the same (always `false` for a `pending` row). After an active write `session.Expiration` holds the written instant, also when `touch` returns `false`. A `pending` write, and a touch that writes nothing, leave it as it was passed in, except that with `only` it takes the stored `Expiration` when another request wrote the same entry first.

```mermaid
sequenceDiagram
  participant I as DefaultSessionIssuer
  participant S as RedisSessionStore
  participant R as Redis
  I->>S: touch(session, only)
  loop up to 10 rounds
    S->>R: GET session:<id>
    R-->>S: raw row
    S->>S: gone, unreadable, other State or expired? return false
    S->>S: the entry (argument only) changed since the first round? return false
    S->>S: applyRenewedExpiration(stored row + that entry)
    S->>R: EVAL compare-and-set(raw, next, PEXPIREAT)
    R-->>S: 1 written, or 0 changed meanwhile
  end
  S-->>I: true when the expiration changed
```

### Delete, `delete(sessionId)`

1. `GET` reads the row to learn its index sets.
2. One `MULTI` runs `DEL session:<sessionId>` and `SREM` from each set.
3. It returns `true` when `DEL` removed the key.

### Revocation, `deleteBySubject(subject, opts)`

1. `SMEMBERS session:subject:<principalKey>` reads the ids, plus `session:impersonator:<principalKey>` when `includeImpersonations` is `true`. The id `opts.except` and ids already handled are left out.
2. `lookup()` reads the rows of up to 1,000 ids with one `MGET`. A row whose `Subject` (or `Impersonator`, for the impersonator set) is the subject matches. Members whose row is gone are **stale**. A row that names another principal in that field is **foreign**: only a write outside the store leaves one, or a `save` that changes the owner of an existing id (the session issuer never does; it always saves under a new id). A member whose row is not a JSON object, has no readable `Subject` or names nobody in that field stays in the set, and its row stays too.
3. One `MULTI` deletes every matched and every foreign row of these ids with its set memberships and removes the stale members. Steps 2 and 3 repeat for the next 1,000 ids.
4. The count grows for every matched row that `DEL` removed and that was live when read. Expired and foreign rows are deleted but not counted.
5. Steps 1 to 4 repeat until a pass finds no new id, so a session saved for the subject during the call (a rotation racing a ban) also ends.

### Revocation by IdP session or tenant, `deleteByExternalKey(key)`, `deleteByTenant(tenant)`

Both work as `deleteBySubject` over one set, `session:external:<key>` or `session:tenant:<tenant>`, and return the number of live sessions they removed. Both reject a value that is not text with `InvalidArgument`.

### Listing, `listBySubject(subject, opts)`

1. The sets and rows are read as in revocation, 1,000 ids at a time.
2. Foreign rows and stale members of these ids are deleted in one `MULTI`. An expired row stays until its TTL ends.
3. It returns the live rows. `SessionId` is the storage key (the sha256 of the raw id), not the cookie value.

### Truncate, `truncate()`

`SCAN` with `MATCH` on the session rows and on the pattern of each kind of index set (`keyPatterns()`, behind the escaped `keyPrefix`) in batches of about 500, then `DEL` of each batch. It never runs `FLUSHDB`, and keys outside the store's prefix stay.

## Configuration

`RedisSessionStore` reads `authn.session.redis`; its schema types the keys below and passes any other ioredis option through. The other keys belong to `@spinajs/authn-session` and are listed because the store depends on them.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.service` | `string` | `'MemorySessionStore'` | `'RedisSessionStore'` or the class name of a subclass | Picks this store |
| `authn.session.redis` | `RedisOptions` (ioredis) | not set: `{}`, so `127.0.0.1:6379`, db `0` | any ioredis constructor options | Passed to `new Redis()` |
| `authn.session.redis.url` | `string` | none | `redis://` or `rediss://` | The connection as one URL; what it names wins over the options below |
| `authn.session.redis.host` | `string` | `'localhost'` (ioredis) | | Redis host |
| `authn.session.redis.port` | `integer` | `6379` (ioredis) | `1`-`65535` | Redis port |
| `authn.session.redis.path` | `string` | none | not empty | Unix socket; replaces `host` and `port` |
| `authn.session.redis.username` | `string` | none | | ACL user name for `AUTH` |
| `authn.session.redis.password` | `string` | none | not beginning like `name://` | `AUTH` password. A reference whose [protocol](../configuration/05-config-var-protocols.md) nobody registered is refused at boot |
| `authn.session.redis.db` | `integer` | `0` (ioredis) | `>= 0`; `0`-`15` on a default server | Database index |
| `authn.session.redis.keyPrefix` | `string` | `''` | | Prefix of every key the store writes, scans and truncates |
| `authn.session.redis.tls` | `object` | none | Node `tls.connect` options | Turns on TLS |
| `authn.session.redis.sentinels`, `authn.session.redis.name` | `{ host, port }[]`, `string` | none | at least one node, a port as above; not empty | Connects through Redis Sentinel to the named master. `name` is required with `sentinels` |
| `authn.session.expiration.service` | `string` | `'SlidingCappedExpiration'` | `'AbsoluteExpiration'`, `'SlidingExpiration'`, `'SlidingCappedExpiration'`, a custom class name | Expiration strategy the store applies on `save` and `touch` |
| `authn.session.expiration.ttl` | `integer` | `30` | `>= 1` | Idle timeout, minutes |
| `authn.session.expiration.maxLifetime` | `integer` | `480` | `>= 1` | Hard cap of `SlidingCappedExpiration`, minutes |
| `authn.session.pendingTtlSeconds` | `integer` | `300` | `>= 1` | Lifetime of a pending (pre-MFA) session; the store never extends it |

```ts
export default {
  authn: {
    session: {
      service: 'RedisSessionStore',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
      redis: {
        host: 'sessions.internal',
        port: 6380,
        password: process.env.REDIS_PASSWORD,
        db: 1,
        keyPrefix: 'shop:',
        tls: { servername: 'sessions.internal' },
      },
    },
  },
};
```

## Schema

Every key is written under `authn.session.redis.keyPrefix`; ioredis adds the prefix.

| Key | Redis type | Value | Expiry |
| --- | --- | --- | --- |
| `session:<SessionId>` | string | The [session JSON](#session-key) | `PEXPIREAT` at `Expiration`; none when the session never expires |
| `session:subject:<principalKey>` | set | `SessionId`s whose `Subject` is the principal | None; stale members are removed when met |
| `session:impersonator:<principalKey>` | set | `SessionId`s whose `Impersonator` is the principal | None; stale members are removed when met |
| `session:external:<ExternalKey>` | set | `SessionId`s of one IdP session, read by `deleteByExternalKey` (back-channel logout) | None; stale members are removed when met, and a member whose row carries another key is deleted with its row, not counted |
| `session:tenant:<Tenant>` | set | `SessionId`s bound to one tenant, read by `deleteByTenant` | None; stale members are removed when met, and a member whose row carries another tenant is deleted with its row, not counted |

`<principalKey>` is `principalKey(ref)` from `@spinajs/authn/contracts`: the type with `%` escaped as `%25` and `:` as `%3A`, a `:`, then the id. `{ type: 'user', id: '42' }` is `user:42`. The store reads `Subject` and `Impersonator` back with `parsePrincipalKey`: a text `principalKey` never writes, such as a type with a bare `%` (`user%x:admin`), is unreadable. Such a `Subject` reads as absent and such an `Impersonator` as expired, since a revocation's equality could never match it.

### Session key

| Field | Type | Meaning |
| --- | --- | --- |
| `Subject` | `string` | Owner as a principal key; while impersonating, the target. A value without a readable `Subject` reads as absent |
| `Impersonator` | `string`, optional | The impersonating principal key. An absent field or `null` means not impersonated. Any other value that is not a principal key with a non-empty type and id (an empty string, a number, `'admin'`, `'user:'`) makes the session count as expired |
| `State` | `'active' \| 'pending'` | Any other value, or none, makes the session count as expired |
| `Creation` | ISO 8601 string | Issue time. A missing value, or one that is not an ISO 8601 instant, makes the session count as expired |
| `Expiration` | ISO 8601 string, optional | Only an absent field means never expires. Any other value that is not an ISO 8601 instant (an empty string, `null`, a number, `false`) counts as already passed |
| `Data` | `string` | `encodeSessionData(session.Data)`: JSON that keeps `Map`, `Set` and luxon `DateTime` values. A value it never writes makes the session count as expired |
| `ExternalKey` | `string`, optional | The IdP session the login came from, `sha256(provider + '\0' + sid)`. An absent field or `null` means none. Any other value that is not a string (a number, an object) makes the session count as expired |
| `Tenant` | `string`, optional | The tenant id the session is bound to. An absent field or `null` means none. Any other value that is not a string makes the session count as expired |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Session store | `SessionProvider`, singleton, chosen by class name from `authn.session.service`; also registered as `RedisSessionStore` | `MemorySessionStore` (`@spinajs/authn-session`) | `RedisSessionStore` (this package), `DbSessionStore`, `DynamoDbSessionProvider` | Set `authn.session.service`; subclass `RedisSessionStore` with `@Injectable(SessionProvider)`. See [Extending the Redis store](03-extending-the-redis-store.md#session-store-subclass-redissessionstore) |
| Redis connection | `RedisSessionConnection`, singleton | `new Redis(authn.session.redis)` | none shipped | Subclass it and register the subclass. See [Extending the Redis store](03-extending-the-redis-store.md#redis-connection-redissessionconnection) |
| Expiration strategy | `SessionExpirationProvider`, resolved by name from `authn.session.expiration.service` | `SlidingCappedExpiration` | `AbsoluteExpiration`, `SlidingExpiration` | Register a class with `@Injectable(SessionExpirationProvider)` and name it in config. See [Extending the Redis store](03-extending-the-redis-store.md#expiration-strategy-sessionexpirationprovider) |
| Row reader | `StoredSessionReader`, singleton | `StoredSessionReader` (`@spinajs/authn-session`) | none shipped | Register a subclass; it then serves every store |
| Logger | `@Logger('redis-session-store')`; damaged rows: `session-store` | `Log` from `@spinajs/log` | | Route the two categories with `logger.rules` |

## Important behaviour

- **Liveness is judged in Node.** `restore`, `touch`, `listBySubject` and `deleteBySubject` compare `Expiration` with `DateTime.now()`. The Redis TTL frees memory, and Redis applies it by its own clock: a Redis clock ahead of the app ends sessions early by the difference, one behind only keeps dead keys longer.
- **`touch` renews the stored row, never the caller's view.** An `AbsoluteExpiration` session ends at its stored instant and the `SlidingCappedExpiration` cap counts from the stored `Creation`, whatever `Expiration` or `Creation` the session passed to `touch` carries.
- **Requests that write different entries at the same time all keep their value.** `SessionIssuer.set` and the renewal in `restore` name the one entry they write. More than ten writes of one session at the same moment can end in the error of step 5; the caller of `set` then knows that its value is not stored.
- **`touch` never re-creates a row.** The compare-and-set writes only over the exact value it read, so a session deleted (logout, ban) between the read and the write stays deleted.
- **`touch` never extends a pending row,** nor a row that turned `pending` after the caller read it: the stored `State` must equal `session.State`. A pending touch writes `Data` only and keeps the stored expiration and the key's TTL, even when the view carries no `Expiration`, a later one or an earlier one.
- **`save` is an upsert without a compare.** It overwrites whatever the key holds. Only `touch` is guarded.
- **Revocation catches races.** `deleteBySubject` repeats until a pass finds nothing new, so a rotation that saves a new id during a ban is ended too.
- **Index sets heal themselves.** A member whose row is gone or owned by another subject is removed the next time a listing or a revocation reads that set. A `save` also removes ids whose row is gone, out of 10 random members of each set it writes to. So a set in use holds little more than its live sessions, and one that grew large under an older version shrinks with every login. Nothing scans the sets in the background: a set that gets no new session keeps its dead ids until it is read. The set of an external login gets no new session after that login ends, so when the session ends by the TTL, the set stays in Redis with its id.
- **A damaged row signs nobody in, and it stays.** `restore` returns `null`, so the user signs in again; a listing leaves the session out and `touch` returns `false`. None of them deletes the row or takes its id out of an index set, so the session is back once a process can read it. A revocation by its `Subject` deletes it without counting it. Each read logs one warning. No warning names the session id, the storage key of a bearer credential, or quotes a stored value.
- **A process that cannot read a row treats the user as signed out.** During a rolling update this can happen in a process of the old version, for a session that a newer one stored. The processes that can read the row still accept the session.
- **What a revocation does not find.** `deleteByExternalKey`, `deleteByTenant` and the search by impersonator do not delete a row whose own `ExternalKey`, `Tenant` or `Impersonator` cannot be read. No revocation deletes a value that is not a JSON object or has no readable `Subject`. This process signs nobody in with such a row, and its key goes at its TTL, if it has one.
- **A Redis outage fails requests, not the boot.** The boot sends no command. While Redis is unreachable, each store call fails once ioredis gives up the command (`maxRetriesPerRequest`).
- **Connection errors are logged, once per outage.** The line goes to the `redis-session-store` logger. Errors that leave the store and the logged one keep ioredis's class and message, without the command arguments ioredis attaches (`err.command`): session keys, stored values, the Redis password after a refused `AUTH`. The same holds for the queued errors in an `EXECABORT` error's `previousErrors`, and for the arguments Redis quotes in its reply to a command it does not know.
- **No Cluster.** `MULTI` spans keys in different hash slots, and `SCAN` reads one node.
- **A revocation costs memory for the ids of the whole set.** It holds all ids of the set in memory, but the sessions of 1,000 ids at a time.
- **A large revocation is not one transaction.** Each 1,000 ids end in a `MULTI` of their own. When Redis fails in between, the call throws, the sessions of the finished transactions stay ended, and the others are still in their sets: call it again.
- **`truncate()` deletes every key matching the session-row and index-set patterns under the prefix (`session:*` by default).** With an empty `keyPrefix` it also deletes `session:*` keys another application wrote to the same database.

## Best practices

- Set a `keyPrefix` (for example `'shop:'`) or a dedicated `db`, so `truncate()` touches only this application's keys.
- Configure Redis with `maxmemory-policy noeviction` or a `volatile-*` policy. Under `allkeys-*` Redis can evict an index set, and a ban then misses the sessions that set listed.
- Revoke through `deleteBySubject(subject, { includeImpersonations: true })` when banning a user, so the impersonations that user started end too.
- Use `listBySubject()` for "signed-in devices" views; its `SessionId` values are storage keys, so never show or compare them with cookie values.

## Patterns and antipatterns

```ts
// Don't: FLUSHDB wipes every key in the database, not only sessions, and skips the prefix.
await redis.flushdb();

// Do: removes this store's keys only.
await store.truncate();
```

```ts
// Don't: a ban that ignores impersonation leaves the sessions the banned admin started as someone else alive.
await store.deleteBySubject({ type: 'user', id: adminUuid });

// Do
await store.deleteBySubject({ type: 'user', id: adminUuid }, { includeImpersonations: true });
```

## Examples

### Sign a banned user out on every device

```ts sample
import { DI } from '@spinajs/di';
import { RedisSessionStore } from '@spinajs/session-provider-redis';

/** Ends every session of the user, and every session they started while impersonating someone. */
export async function signOutEverywhere(userUuid: string): Promise<number> {
  const store = await DI.resolve(RedisSessionStore);
  return store.deleteBySubject({ type: 'user', id: userUuid }, { includeImpersonations: true });
}
```

### Sign out the other devices after a password change

```ts sample
import { DI } from '@spinajs/di';
import { RedisSessionStore } from '@spinajs/session-provider-redis';

/** `currentKey` is the storage key of the session that changed the password (`ISession.SessionId`). */
export async function signOutOtherDevices(userUuid: string, currentKey: string): Promise<number> {
  const store = await DI.resolve(RedisSessionStore);
  return store.deleteBySubject({ type: 'user', id: userUuid }, { except: currentKey });
}
```

### List a user's devices with their last expiry

```ts sample
import { DI } from '@spinajs/di';
import { RedisSessionStore } from '@spinajs/session-provider-redis';

export interface DeviceRow {
  signedInAt: string;
  expiresAt: string | null;
  impersonated: boolean;
}

export async function devicesOf(userUuid: string): Promise<DeviceRow[]> {
  const store = await DI.resolve(RedisSessionStore);
  const sessions = await store.listBySubject({ type: 'user', id: userUuid });
  return sessions.map((s) => ({
    signedInAt: s.Creation.toISO() ?? '',
    expiresAt: s.Expiration ? s.Expiration.toISO() : null,
    impersonated: s.Impersonator !== undefined,
  }));
}
```

## Related

- [Extending the Redis store](03-extending-the-redis-store.md): subclassing, the connection hook, custom expiration.
- [`@spinajs/authn-session`](../authn-session/README.md): ids, hashing, rotation and states the issuer applies before calling this store.
- [Config-selected services](../configuration/08-config-selected-services.md#autoinjectservice): how `authn.session.service` picks the store.
