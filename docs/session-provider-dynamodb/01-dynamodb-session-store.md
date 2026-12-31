# DynamoDB session store

`DynamoDbSessionProvider` is a `SessionProvider` that keeps each session as one DynamoDB item keyed by `SessionId`. Use it when the app runs on AWS, has several instances, and should not run a SQL database or Redis only for sessions.

## How it works

`SessionIssuer` (`DefaultSessionIssuer` in `@spinajs/authn-session`) is the only caller in a normal app. It hashes the raw id, picks the state and the pending expiration, and calls the store. The rules that every store keeps are in [Writing a session store](../authn-session/05-writing-a-session-store.md#how-it-works); these are the requests that keep them in DynamoDB:

1. **Boot.** `DefaultSessionIssuer.Store` is injected by `@AutoinjectService('authn.session', SessionProvider)`. It picks the `SessionProvider` class whose name equals `authn.session.service`. DI awaits `DynamoDbSessionProvider.resolve()`, which builds the client and, unless `createTable` is `false`, creates a missing table and turns on its TTL (see [Client and table provisioning](02-client-and-table-provisioning.md)).
2. **`save(session)`** sends one `PutItemCommand` (an upsert). A session with no `Expiration` first gets one from `applyInitialExpiration()`, which asks the configured `SessionExpirationProvider`. A `pending` session without `Expiration` throws `InvalidOperation('A pending session must carry its own expiration ...')`.
3. **`restore(sessionId)`** sends a strongly consistent `GetItemCommand`. It returns `null` when the item is missing, has no readable `Subject`, or is expired (`Expiration <= now`). An item with an attribute that [cannot be read](#items-that-cannot-be-read) counts as expired.
4. **`touch(session, only?)`** renews the STORED item, never the caller's view. The caller's session supplies only `Data`, or with `only` that one entry of `Data` (and the `SessionId` and `State` the item is matched on); its `Expiration` and `Creation` are never read.

   1. It reads the item with a strongly consistent `GetItemCommand`, the same read as `restore`. That is one more read per `touch`: a strongly consistent read of one item by its key, which DynamoDB bills as one read capacity unit per 4 KB of item size, twice an eventually consistent read. The store does not use eventually consistent reads, so that a logout or revocation on one instance is seen by the next `touch` on any other. `touch` runs at most once per `authn.session.touchThresholdSeconds` per session from `refresh`, plus once per `SessionIssuer.set`.
   2. It returns `false` and writes nothing when the item is missing, has no readable `Subject`, is expired (an item with an attribute that [cannot be read](#items-that-cannot-be-read) is), or is stored in another `State` than the caller's.
   3. It builds the renewal from the stored item with the caller's `Data` (with `only`, the stored `Data` plus the caller's entry) and passes it to `applyRenewedExpiration()`. So an `AbsoluteExpiration` session keeps its stored end and the `SlidingCappedExpiration` cap stays `Creation + maxLifetime` of the stored item, whatever the caller's view carries.
   4. It sends one conditional `UpdateItemCommand` that writes `Expiration` and `Data` only (`REMOVE` of `Expiration` when the strategy renews to no expiration). The condition: the item exists, its `State` equals the caller's `State`, it is not expired, and its `Creation` and `Data` are still the ones the store read.
   5. When the condition fails, the item has changed since the read, so the store starts again at step 1. It ends with `false` when the item may no longer be renewed (deleted, expired, turned `pending`), and with `only` also when another request has written the same entry: that write counts as the later one. After ten lost writes in a row `touch` throws `SessionWriteConflict` of `@spinajs/authn-session`: `SessionIssuer.set()` passes it on, and `restore()` skips the renewal.
   6. It returns `true` when the written expiration differs from the stored one. Once an active write lands, the caller's `session.Expiration` is the written value, also when `touch` returns `false`; when nothing is written the caller's session is left as it came in, except that after a lost write an active session takes the stored `Expiration`.

   For a `pending` session it writes `Data` only (`SET #data = :data`): the stored `Expiration`, the TTL attribute, stays as stored, so a pending session is never extended and never loses its expiry (A09), and `touch` returns `false`. To set an expiration on purpose, `save` the session; to end a session early, delete it (`SessionIssuer.revoke`).
5. **`delete(sessionId)`** sends one `DeleteItemCommand` with `ReturnValues: 'ALL_OLD'`. It returns `true` only when this call removed the item.
6. **`deleteBySubject(subject, opts)`** and **`listBySubject(subject, opts)`** scan the table (see [Subject lookup](03-subject-lookup.md)). `deleteBySubject` returns how many live sessions it ended; `listBySubject` returns live sessions only. **`deleteByExternalKey(externalKey)`** and **`deleteByTenant(tenant)`** scan and delete the same way, on `ExternalKey` and `Tenant`. `deleteByTenant` rejects with `InvalidArgument` when the value is not text.
7. **`truncate()`** scans every `SessionId` and deletes the items one by one. It keeps the table.
8. **`dispose()`** destroys the `DynamoDBClient`.

```mermaid
sequenceDiagram
  participant App as authn-http / app code
  participant Issuer as DefaultSessionIssuer
  participant Store as DynamoDbSessionProvider
  participant Exp as SessionExpirationProvider
  participant DDB as DynamoDB table
  App->>Issuer: issue(identity, facts)
  Issuer->>Store: save(UserSession{SessionId: sha256(raw id)})
  Store->>Exp: initial(session)
  Store->>DDB: PutItem
  App->>Issuer: restore(rawId)
  Issuer->>Store: restore(sha256(rawId))
  Store->>DDB: GetItem (ConsistentRead)
  Issuer->>Store: touch(session, only)
  Store->>DDB: GetItem (ConsistentRead)
  Store->>Exp: renew(stored item + session.Data)
  Store->>DDB: UpdateItem IF exists AND State = :state AND not expired AND Creation = :cr AND Data = :read
  Note over Store,DDB: condition fails: read again, at most ten rounds
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.service` | `string` | `'MemorySessionStore'` | a registered `SessionProvider` class name | Set to `'DynamoDbSessionProvider'` (or your subclass name) to use this store. |
| `authn.session.aws.table` | `string` | none | a non-empty DynamoDB table name | Table that holds the sessions. Required: `resolve()` throws when it is missing, and the schema refuses an empty one at boot. |
| `authn.session.aws.config` | `DynamoDBClientConfig` | `{}` | any `@aws-sdk/client-dynamodb` client config | Passed to `new DynamoDBClient()`: `region`, `endpoint`, `credentials`, `maxAttempts` and so on. |
| `authn.session.aws.createTable` | `boolean` | `true` | | Create the table and turn on its TTL at boot. Set it to `false` when infrastructure code does that. |
| `authn.session.expiration.service` | `string` | `'SlidingCappedExpiration'` | `AbsoluteExpiration`, `SlidingExpiration`, `SlidingCappedExpiration` | Strategy the store asks for initial and renewed expirations. See [`@spinajs/authn-session`](../authn-session/README.md). |
| `authn.session.expiration.ttl` | `integer` | `30` | minutes, `>= 1` | Idle or absolute lifetime, per strategy. |
| `authn.session.expiration.maxLifetime` | `integer` | `480` | minutes, `>= 1` | Cap for `SlidingCappedExpiration`. |
| `authn.session.pendingTtlSeconds` | `integer` | `300` | seconds, `>= 1` | Lifetime of a pending (pre-MFA) session; the store never extends it. |

What `config` leaves out, such as the region and the credentials, comes from the AWS SDK default chain (environment variables, shared config files, the instance or task role). The key `authn.session.aws.configPath` of SpinaJS 3 is refused at boot: put the content of that file into `config`.

```ts
authn: {
  session: {
    service: 'DynamoDbSessionProvider',
    expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
    aws: {
      table: 'app_sessions',
      config: { region: 'eu-central-1' },
    },
  },
}
```

## Schema

### `<authn.session.aws.table>`

Key schema: `SessionId` (`HASH`, type `S`). No secondary indexes. TTL attribute: `Expiration`.

| Column | Type | Meaning |
| --- | --- | --- |
| `SessionId` | `S` | Storage key: `sha256(raw id)` as hex. |
| `Subject` | `S` | Owner as a principal key, `type:id`, with `:` and `%` in the type escaped as `%3A` and `%25` (`{ type: 'user', id: '77' }` is `user:77`). While impersonating, the target. |
| `ImpersonatorId` | `S` | Impersonator as a principal key. Only an absent attribute means nobody impersonates. Any other value that is not a principal key with a non-empty type and id (another type such as `N` or `NULL`, `''`, `'admin'`, `':admin'`, `'user:'`) makes the session count as expired. |
| `ExternalKey` | `S` | The IdP session the login came from, `sha256(provider + '\0' + sid)`; read by `deleteByExternalKey` (back-channel logout). Only an absent attribute means none. A value that is not of type `S` makes the session count as expired; any string, `''` included, is a key. |
| `Tenant` | `S` | The tenant id the session is bound to; read by `deleteByTenant`. Only an absent attribute means none. A value that is not of type `S` makes the session count as expired. |
| `State` | `S` | `active` or `pending`. Any other value, or none, makes the session count as expired. |
| `Creation` | `S` | Creation instant, ISO 8601. Every item has one. |
| `Expiration` | `N` | Absolute expiration in epoch **seconds** (fractional, so the millisecond is kept). Absent means the session never expires. A value that is not a number in the range of a date makes the session count as expired. |
| `Data` | `S` | Session data as JSON, written by `encodeSessionData` (keeps `Map`, `Set` and luxon `DateTime`). Every item has it. |

### Items that cannot be read

The store reads every item with `StoredSessionReader` of `@spinajs/authn-session`, which treats a [damaged item](../authn-session/05-writing-a-session-store.md#damaged-rows) in the same way in every store. When `ImpersonatorId`, `ExternalKey`, `Tenant`, `State`, `Creation`, `Expiration` or `Data` cannot be read, the session keeps its owner and counts as expired: `restore` answers `null`, listings leave it out, `touch` does not extend it, and `deleteBySubject(subject)` deletes it without counting it. Each read logs one warning on the logger `session-store` with the subject and the fields (`ImpersonatorId` is named `Impersonator`), never the session id or another stored value.

An item without a readable `Subject` (a principal key with a non-empty type and id) reads as absent. `Subject` and `ImpersonatorId` are read with `parsePrincipalKey`: a text `principalKey` never writes, such as a type with a bare `%` (`user%x:admin`), is unreadable, so such a `Subject` reads as absent and such an `ImpersonatorId` as expired.

`deleteBySubject(admin, { includeImpersonations: true })`, `deleteByExternalKey` and `deleteByTenant` filter on the exact `S` value, so they cannot find an item whose `ImpersonatorId`, `ExternalKey` or `Tenant` is the unreadable one. That item signs nobody in and stays in the table until a revocation that matches on another attribute, `delete(id)` (logout) or its TTL removes it.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `SessionProvider` | `@Injectable(SessionProvider)` on `DynamoDbSessionProvider`, also registered as itself; singleton; registered when the module is imported. Resolved by name from `authn.session.service` via `@AutoinjectService`. | `MemorySessionStore` (`authn-session` default config) | `DynamoDbSessionProvider` (this package), `DbSessionStore`, `RedisSessionStore` | Subclass, decorate `@Injectable(SessionProvider)`, set `authn.session.service` to the subclass name. |
| `DynamoDBClient` | Not in DI. Built by the protected `createClient(cfg)` in `resolve()`. | `new DynamoDBClient(cfg)` | none | Override `createClient` ([page](02-client-and-table-provisioning.md)). |
| Table creation | `DynamoDbTables` of [`@spinajs/dynamodb`](../dynamodb/README.md), injected; called by `resolve()`. | On-demand table keyed by `SessionId`, TTL on `Expiration` | none | Set `createTable: false` and create the table yourself ([page](02-client-and-table-provisioning.md)). |
| Subject lookup | Protected `matching()` and `scan()`, called by `listBySubject` and `deleteBySubject`; `deleteMatching()`, called by `deleteByExternalKey` and `deleteByTenant`. | Strongly consistent paged `Scan` with a filter | none | Override `matching` or `deleteMatching` ([page](03-subject-lookup.md)). |
| Item decoding | Protected `toSession(item)`, which maps the attributes and calls `Reader.read()`. | The item layout above, read by [`StoredSessionReader`](../authn-session/05-writing-a-session-store.md) | none | Override to read extra attributes; call `super.toSession()` first. |
| `SessionExpirationProvider` | `@AutoinjectService('authn.session.expiration', ...)` on the `SessionProvider` base; consumed, not owned. | `SlidingCappedExpiration` | `AbsoluteExpiration`, `SlidingExpiration` | Set `authn.session.expiration.service`; see [`@spinajs/authn-session`](../authn-session/README.md). |

The protected members a subclass can read: `Table`, `AwsConfig`, `CreateTable`, `Tables`, `Reader` (the `StoredSessionReader`), `DynamoDb` (the client, set in `resolve()`), `Log` (logger `dynamo-session-store`) and, from the base, `Expiration`.

### Selecting the store

`authn.session.service` is matched against the class **name** of every class registered under `SessionProvider`. So:

- The class must be registered: import `@spinajs/session-provider-dynamodb` (or your subclass module) before `SessionIssuer` resolves.
- An unknown name fails the resolve with `ServiceNotFound: Service <name> is not registered in DI container`.
- A subclass is selected by its own class name, not by `'DynamoDbSessionProvider'`.

### `DynamoDbSessionProvider`: custom implementation

Subclass it when you need behaviour around the store calls: auditing, metrics, extra item attributes on read, or a different lookup. Every public method can be wrapped with `super`; the protected hooks change one step. A wrapper of `touch` must pass `only` on (`super.touch(session, only)`), or a renewal overwrites what another request stored meanwhile. Register the subclass with `@Injectable(SessionProvider)` and name it in `authn.session.service`. Registration happens at import time, so import the module before the app resolves `SessionIssuer`.

```ts sample
import { DynamoDbSessionProvider } from '@spinajs/session-provider-dynamodb';
import { SessionProvider } from '@spinajs/authn-session';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';

// Config: authn.session.service = 'AuditedDynamoSessionStore'
@Injectable(SessionProvider)
export class AuditedDynamoSessionStore extends DynamoDbSessionProvider {
  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    const ended = await super.deleteBySubject(subject, opts);
    this.Log.info(`Revoked ${ended} session(s) of ${subject.type}:${subject.id} in table ${this.Table}`);
    return ended;
  }
}
```

## Important behaviour

- **Every read is strongly consistent.** `GetItem` and every `Scan` page use `ConsistentRead: true`, so a logout or revocation is seen at once by every instance.
- **Expiry is judged in Node, not by DynamoDB.** TTL deletion is eventual, so `restore`, `listBySubject` and `touch` treat `Expiration <= now` as gone even while the item still exists.
- **`Expiration` is stored in epoch seconds,** the unit DynamoDB TTL reads, so TTL eventually removes expired items. TTL ignores a value more than five years in the past, so `save` and `touch` write an `Expiration` that is not after now (such as the epoch `SessionProvider` gives an expiration it cannot compute, or an invalid `DateTime`) as the current time: the item still reads as expired, and TTL deletes it.
- **`touch` never changes ownership or state.** It writes `Expiration` and `Data` only; `Subject`, `ImpersonatorId` and `State` stay as stored. A row that turned `pending`, was deleted or expired between the read and the write is not extended and not re-created.
- **Renewing a session keeps what another request stored meanwhile.** `SessionIssuer` names the one entry it writes (`only`), so every other entry of `Data` stays as it is stored. A write that comes second is refused, reads the item again and is repeated: one more `GetItem` and one more `UpdateItem`. DynamoDB bills the refused write too, by the size of the item.
- **`touch` never takes a lifetime from the caller.** The renewal is computed from the stored item; the caller's `Expiration` and `Creation` neither extend nor shorten the session.
- **`touch` on a never-expiring session** (no `Expiration`, strategy returns `undefined`) removes nothing, writes `Data` and returns `false`.
- **`save` is an unconditional overwrite.** It does not check that the item exists or its state.
- **An item that [cannot be read](#items-that-cannot-be-read) never throws.** It counts as expired, so one bad item cannot break a revocation or a listing.
- **`deleteBySubject` counts only items that were live when read and that this call deleted.** It also deletes the subject's expired items without counting them.
- **`truncate` deletes item by item.** It keeps the table, because a deleted table stays `DELETING` for a while and cannot be recreated at once.
- **Item size limit.** DynamoDB items are limited to 400 KB, and `Data` holds everything set through `SessionIssuer.set()`. Keep session data small.

## Best practices

- Name the table per environment (`app_sessions_staging`, `app_sessions_prod`), because `truncate()` empties the whole table.
- Give the app role `dynamodb:GetItem`, `PutItem`, `UpdateItem`, `DeleteItem` and `Scan` on the table. Only when the store creates the table (`createTable: true`, the default), add `DescribeTable`, `DescribeTimeToLive`, `CreateTable` and `UpdateTimeToLive`.
- Revoke through `SessionIssuer.revokeAll()`, not `DynamoDbSessionProvider.deleteBySubject()`: the issuer turns the `except` handle into the storage key the store compares.
- Prefer `authn.session.aws.config` with no `credentials` on AWS, so the instance or task role signs the requests.

## Patterns and antipatterns

```ts
// Don't: the store keys items by the storage key, so a raw cookie id finds nothing.
await store.delete(rawIdFromCookie);

// Do
await issuer.revoke(handle);
```

## Examples

### Point the store at DynamoDB Local in tests

```ts
authn: {
  session: {
    service: 'DynamoDbSessionProvider',
    aws: {
      table: 'test_sessions',
      config: {
        region: 'local',
        endpoint: 'http://localhost:8000',
        credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
      },
    },
  },
}
```

### Show a user their active devices

```ts sample
import '@spinajs/session-provider-dynamodb';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';

export async function activeDevices(userUuid: string) {
  const issuer = await DI.resolve(SessionIssuer);
  const sessions = await issuer.list({ type: 'user', id: userUuid });
  return sessions.map((s) => ({ handle: s.handle, lastSeen: s.lastSeenAt, device: s.userAgent ?? 'unknown' }));
}
```

### Count live sessions per subject for an admin report

```ts sample
import { DynamoDbSessionProvider } from '@spinajs/session-provider-dynamodb';
import { DI } from '@spinajs/di';

export async function liveSessionCount(userUuids: string[]): Promise<Map<string, number>> {
  const store = await DI.resolve(DynamoDbSessionProvider);
  const counts = new Map<string, number>();
  for (const id of userUuids) {
    const sessions = await store.listBySubject({ type: 'user', id }, { includeImpersonations: true });
    counts.set(id, sessions.length);
  }
  return counts;
}
```

Each `listBySubject` call scans the whole table; run such reports off-peak.

## Related

- [Client and table provisioning](02-client-and-table-provisioning.md): how `resolve()` builds the client and the table.
- [Subject lookup](03-subject-lookup.md): the scan behind `listBySubject` and `deleteBySubject`.
- [Writing a session store](../authn-session/05-writing-a-session-store.md): the store contract, damaged items and the conformance suite, shared by all stores.
- [`@spinajs/authn-session`](../authn-session/README.md): ids, rotation, states and expiration strategies.
- [`@spinajs/configuration` config-selected services](../configuration/08-config-selected-services.md): how `authn.session.service` picks the class.
