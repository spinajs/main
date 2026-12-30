# Database session store

`DbSessionStore` keeps sessions in the `user_sessions` table. Use it when sessions must survive a restart and be shared by several application instances that already share a SQL database.

## How it works

### Selection, at boot

1. Importing `@spinajs/session-provider-db` runs `@Injectable(SessionProvider)` on `DbSessionStore`. It is registered under the `SessionProvider` token and as itself.
2. `DefaultSessionIssuer` (from `@spinajs/authn-session`) declares `@AutoinjectService('authn.session', SessionProvider) Store`. When the issuer is built, the DI container reads `authn.session.service` and picks the registered `SessionProvider` whose class name equals that value.
3. The container builds `DbSessionStore` once (singleton). The store injects the `Orm`, so building it also starts the `Orm`: with [pending migrations](02-session-table-and-migrations.md#connection) the start of the application fails, not the first request. An application that migrates itself calls `resolveMigrationTool()` and `migrate()` before it resolves the session store, the session issuer or anything that uses them; after the store the call [is refused](../orm/31-running-migrations.md). Then `DbSessionStore.resolve()` starts a timer that calls `cleanupExpired()` every `authn.session.db.cleanupInterval` milliseconds; `0` starts no timer. The timer is `unref()`-ed, so it never keeps the process alive.
4. `DbSessionStore.dispose()` stops the timer. The container disposes the store before the `Orm`, so no sweep starts on a closed connection. It does not wait for a sweep that is still running: such a sweep can fail and log an error, and a later one deletes what it left.

### Save, `save(session)`

1. When `session.Expiration` is `undefined`, `SessionProvider.applyInitialExpiration()` asks the configured `SessionExpirationProvider` for the initial expiration. A `pending` session without an expiration throws `InvalidOperation`: the issuer must set it from `authn.session.pendingTtlSeconds`.
2. The store builds a `DbSession` with every column set: `Subject` and `ImpersonatorId` as [principal keys](#principal-keys), `Data` through `encodeSessionData()`, and `Expiration` (`NULL` for a never-expiring session). Only an absent (`undefined`) `Expiration` is written as `NULL`: a present value that is not a valid luxon `DateTime` (an invalid `DateTime`, a JS `Date`, a string, a number, `null`) is written as the epoch, so the session is expired. `touch()` of an `active` session writes its renewed `Expiration` the same way; `touch()` of a `pending` session never writes it. `CreatedAt` is `session.Creation`, also when the row already exists.
3. `insert(InsertBehaviour.InsertOrUpdate)` writes the row as one upsert, without reading it first. On a stored `SessionId` it replaces every other column: a session without an impersonator, external key or tenant clears the stored one.

### Restore, `restore(sessionId)`

1. It reads the row by `SessionId` from the primary connection, with a flag that tells a `NULL` `Expiration` from an unreadable one. No row returns `null`.
2. `toSession()` hands the columns to `StoredSessionReader` of `@spinajs/authn-session`. A row without a readable `Subject` returns `null`.
3. A row with another column that cannot be read is a [damaged row](../authn-session/05-writing-a-session-store.md#damaged-rows): it counts as expired, and one warning names the subject and the fields. That covers `Data` that does not decode, a `NULL` or unknown `State`, an [unreadable `Expiration`](#unreadable-expiration) or `CreatedAt`, and an [unreadable `ImpersonatorId`, `ExternalKey` or `Tenant`](#unreadable-impersonatorid-externalkey-or-tenant).
4. An expired session returns `null`. The row stays until the sweep deletes it.

### Touch, `touch(session, only?)`

1. It reads the stored row the same way as `restore`, and `Data` also as the server's text. `touch` returns `false` without writing when there is no row, the row has no readable `Subject`, its `State` or `ImpersonatorId` differs from the session passed in, or it is expired, which includes a damaged row.
2. `SessionProvider.applyRenewedExpiration()` renews a session built from that row, with `Data` from the view. With `only`, it takes that one entry from the view and keeps every other entry as stored; `SessionIssuer` always names the entry it writes. The view's `Expiration` and `Creation` never move the session's end. To set an expiration on purpose, `save` the session; to end it, revoke it. A `pending` session is never extended: its row keeps the expiration it was issued with, whatever `Expiration` the view carries (later, earlier, absent or not a valid `DateTime`). To end a pending session early, delete it (`SessionIssuer.revoke`).
3. One `UPDATE` writes `Data`, and the renewed `Expiration` only for an `active` session, where `SessionId` matches, the stored `State` equals `session.State`, the stored `ImpersonatorId` equals the principal key of `session.Impersonator` (`NULL` when it has none), and the stored `Expiration` is `NULL` or in the future. The read takes no lock: this condition makes a delete, a `State` change or an expiry since the read write nothing. With `only`, the stored `Data` must also still be the text that was read, compared exactly, case and trailing spaces included.
4. When no row was updated, another write came first, so it starts again from step 1. It returns `false` when the row may no longer be renewed or when the entry `only` changed meanwhile (that write counts as the later one). `session.Expiration` then keeps its value in the first case and takes the stored one in the second. After ten lost writes in a row it throws an error.
5. Otherwise, for an `active` session, `session.Expiration` becomes the renewed expiration (a `pending` session's is left as it came in), and `touch` returns `true` when the stored expiration changed, `false` when it stayed the same (always for a `pending` session).

### Revocation, `deleteBySubject(subject, opts)`

It selects the rows whose `Subject` equals the subject's principal key, plus those whose `ImpersonatorId` does when `includeImpersonations` is `true`, without the row keyed `opts.except`:

1. It counts the live sessions with `listBySubject()`, which leaves out expired and [damaged](../authn-session/05-writing-a-session-store.md#damaged-rows) ones. This is the returned number.
2. The first `DELETE` removes the rows with an `Expiration` in the future, or `NULL` on an `active` row.
3. The second `DELETE` removes the rest: the expired rows, and rows saved since step 2, for example by a rotation that raced the revocation.

The rows to delete are chosen in SQL, not from the list of step 1. So the number can differ under load: two sign-outs at the same moment can both count one session, and a session saved after step 1 is deleted but not counted.

`deleteByExternalKey(externalKey)` and `deleteByTenant(tenant)` work the same way on the `ExternalKey` and `Tenant` columns, but without step 1: they read no row and return the number of rows the first `DELETE` removed, which can include a damaged one. Both throw `InvalidArgument` for a value that is not text.

### List, `listBySubject(subject, opts)`

`matching()` reads the rows of the subject, chosen as in a revocation, and the live sessions among them are returned. A damaged row counts as expired and is left out; a warning is logged.

### Expired-session sweep, `cleanupExpired()`

1. It selects up to `authn.session.db.cleanupBatch` keys with `Expiration <= now`, oldest first, and deletes them with `DELETE ... WHERE SessionId IN (...) AND Expiration <= now`, so a row renewed meanwhile is not deleted. It repeats until a round selects fewer keys than the batch size or deletes nothing.
2. A second pass does the same for pending rows without an expiration: `Expiration IS NULL AND (State IS NULL OR State != 'active')`. The store counts such a row as expired. Each pass is its own query, so both read through the `Expiration` index; one `OR` of the two conditions would scan the whole index.
3. It returns the number of deleted rows. The timer logs a positive count at `info` level; a thrown error is logged at `error` level and the next tick tries again.

The timer runs in every application instance. To sweep once per cluster, set `authn.session.db.cleanupInterval` to `0` and import `@spinajs/session-provider-db/scheduler`, which needs `@spinajs/scheduler`. It declares `SessionSweepTask` under the schedule `authn.session.db.sweep`: every 10 minutes, `runOn: 'leader'` (one node in a cluster), `overlap: 'skip'`, `misfire: 'run-once'`. The task calls `cleanupExpired()` of the store that `authn.session.service` names and stores `{ removed }` as the result of the run; it fails when that store is not a `DbSessionStore`. See [Sweep expired sessions from one scheduled job](recipes/02-sweep-expired-sessions-from-a-scheduled-job.md).

```mermaid
sequenceDiagram
  participant Issuer as DefaultSessionIssuer
  participant Store as DbSessionStore
  participant Strategy as SessionExpirationProvider
  participant Db as user_sessions
  Issuer->>Store: save(session)
  Store->>Strategy: initial(session)
  Store->>Db: upsert (InsertOrUpdate)
  Issuer->>Store: restore(sha256(id))
  Store->>Db: SELECT by SessionId
  Store-->>Issuer: ISession or null
  Issuer->>Store: touch(session, only)
  Store->>Db: SELECT by SessionId
  Store->>Strategy: renew(the stored row, with the view's Data)
  Store->>Db: UPDATE Expiration, Data (State, expiry and the Data read guarded)
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.service` | `string` | `MemorySessionStore` (from `@spinajs/authn-session`) | class name of a registered `SessionProvider` | Set to `DbSessionStore` to use this store. |
| `authn.session.db.cleanupInterval` | `integer` | `600000` | 0 to 2147483647 milliseconds | Period of the expired-session sweep in each instance. `0` starts no timer. |
| `authn.session.db.cleanupBatch` | `integer` | `500` | positive integer | Rows selected and deleted per statement by the sweep. |
| `authn.session.expiration.service` | `string` | `SlidingCappedExpiration` | `AbsoluteExpiration`, `SlidingExpiration`, `SlidingCappedExpiration`, or a custom class name | Strategy the store calls in `save()` and `touch()`. Owned by `@spinajs/authn-session`. |
| `authn.session.expiration.ttl` | `integer` | `30` | minutes, `>= 1` | Idle lifetime for the shipped strategies. |
| `authn.session.expiration.maxLifetime` | `integer` | `480` | minutes, `>= 1` | Absolute cap for `SlidingCappedExpiration`. |
| `authn.session.pendingTtlSeconds` | `integer` | `300` | seconds, `>= 1` | Lifetime of a pending (pre-MFA) session; the store never extends it. |
| `db.Aliases['session-provider-connection']` | `string` | unset | a connection `Name` | Binds the store's connection name to an existing connection. See [Session table and migrations](02-session-table-and-migrations.md#connection). |

```ts
this.Config = _.merge(this.Config, {
  authn: {
    session: {
      service: 'DbSessionStore',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
      db: { cleanupInterval: 10 * 60 * 1000 },
    },
  },
  db: {
    Aliases: { 'session-provider-connection': 'main' },
  },
});
```

## Principal keys

`Subject` and `ImpersonatorId` hold `principalKey(ref)` from `@spinajs/authn/contracts`: `<type>:<id>`. In the type, `%` is written `%25` and `:` is written `%3A`; the id is stored as is. The store reads both columns back with `parsePrincipalKey`: a text `principalKey` never writes, such as a type with a bare `%` (`user%x:admin`), is unreadable. Such a `Subject` reads as absent and such an `ImpersonatorId` as expired, since a revocation's equality could never match it.

| `IdentityRef` | Column value |
| --- | --- |
| `{ type: 'user', id: 'u-1' }` | `user:u-1` |
| `{ type: 'svc:ops', id: 'a:b' }` | `svc%3Aops:a:b` |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Session store | `SessionProvider`, singleton, chosen by class name from `authn.session.service` | `MemorySessionStore` (`@spinajs/authn-session`) | `DbSessionStore` (this package), `RedisSessionStore`, `DynamoDbSessionProvider` | Set `authn.session.service`; subclass `DbSessionStore` with `@Injectable(SessionProvider)`. See [Extending the session store](03-extending-the-session-store.md#session-store-subclass-dbsessionstore). |
| Expiration strategy | `SessionExpirationProvider`, singleton, chosen by `authn.session.expiration.service` | `SlidingCappedExpiration` | `AbsoluteExpiration`, `SlidingExpiration` | Register your own `SessionExpirationProvider`. See [Extending the session store](03-extending-the-session-store.md#expiration-strategy). |

### `DbSessionStore` members

| Member | Visibility | Meaning |
| --- | --- | --- |
| `restore(sessionId)` | public | Live session or `null`. |
| `save(session)` | public | Upsert; applies the initial expiration only when none is set. |
| `touch(session, only?)` | public | Update-only renewal; never re-creates a deleted row. With `only`, writes that one entry of `Data`. |
| `delete(sessionId)` | public | `true` only when this call removed the row. |
| `deleteBySubject(subject, opts?)` | public | Revokes a subject's sessions; returns the live count. |
| `listBySubject(subject, opts?)` | public | The subject's live sessions. |
| `deleteByExternalKey(externalKey)` | public | Ends the sessions of one IdP session (back-channel logout); returns the live count. |
| `deleteByTenant(tenant)` | public | Ends the sessions bound to a tenant; returns the live count. |
| `truncate()` | public | Deletes every row through `DbSession.truncate()`. |
| `cleanupExpired()` | public | Deletes expired rows and pending rows without an expiration; returns the count. |
| `resolve()` / `dispose()` | public | Start and stop the sweep timer. |
| `toSession(row)` | protected | Row to `ISession`. Override to read extra columns. |
| `matching(subject, includeImpersonations?)` | protected | Sessions of a subject for `listBySubject()`, expired included. |
| `persistable(expiration)` | protected | The value for the `Expiration` column: `NULL` only for `undefined`, the epoch for anything that is not a valid `DateTime`. Use it when your subclass writes that column. |
| `CleanupInterval`, `CleanupBatch`, `CleanupTimer`, `Log`, `Orm`, `Reader` | protected | Sweep period, sweep batch size, timer handle, `db-session-store` logger, the injected `Orm` and `StoredSessionReader`. |

## Important behaviour

- A damaged row signs nobody in and is never an error: `restore()` answers `null`, `touch()` answers `false` and leaves the row as it is, `listBySubject()` leaves it out. A read logs at most one warning for it, never with the session id or a stored value. `touch()` logs none for a row its query does not select, such as one with a damaged `State` or `ImpersonatorId`: it does not match the session passed in. `deleteBySubject()` deletes it and does not count it.
- A stored `State` other than exactly `active` or `pending` makes the session count as expired (fail closed). A row without a readable `Subject` (a principal key with a non-empty type and id) reads as absent.
- `touch()` never extends a row that is expired, deleted, or stored in another `State`, a `NULL` `State` included. A forged `active` view of a `pending` row returns `false` and changes nothing.
- `touch()` writes `Data` even when it returns `false` because the expiration did not change.
- `touch(session)` without `only` writes all `Data` of the session passed in, over any value stored since it was read.
- Do not call `SessionIssuer.set()` or `restore()` inside a transaction of your own on the session connection. On MySQL every read in it sees the snapshot of the first one, so a session another request changed meanwhile is read as it was, each repeat fails the same way and the call ends in the error of step 4. On every engine the row also stays locked until you commit.
- The store decides from the primary connection: with [read replicas](../orm/24-read-replicas.md) on the session connection, `restore()`, `touch()`, `listBySubject()`, the revocations and the sweep never read a replica. A logout therefore counts from the next request, also while a replica is behind. A proxy that sends these reads to a replica breaks that, and a renewal that lost once can then lose ten times and fail.
- The store does not hash ids. It keys rows by whatever `SessionId` it gets; the issuer passes `sha256(rawId)`.
- `user_sessions` has no foreign key to `users`, so deleting a user does not end the user's sessions; call `SessionIssuer.revokeAll()` first.
- An active session with `Expiration` `NULL` never expires and the sweep never deletes it. A pending row with `Expiration` `NULL` counts as expired: `restore()` returns `null` and the sweep deletes it.
- The second sweep pass reads every row with `Expiration` `NULL` to check its `State`. With a never-expiring strategy every active row has a `NULL` expiration, so each sweep visits all of them.
- The counts of `deleteByExternalKey()` and `deleteByTenant()` come from SQL alone. A damaged row, such as one with an unreadable `Expiration`, is deleted with the others, but can be counted as live.
- An `Expiration` that holds no readable datetime counts as passed: see [Unreadable `Expiration`](#unreadable-expiration).
- `cleanupExpired()` holds at most `cleanupBatch` keys at a time and reads them through the `user_sessions_expiration_idx` index, so a large backlog costs neither memory nor a table scan, and no single `DELETE` locks the table for long.
- Each `DbSessionStore` instance runs its own sweep, unless `authn.session.db.cleanupInterval` is `0`. With several application instances, each sweeps the same table; the deletes are conditional on `Expiration`, so the overlap is harmless.

### Unreadable `Expiration`

An `Expiration` that holds a value no datetime converter reads (text written by hand on SQLite, a MySQL zero date, a PostgreSQL `infinity` or `-infinity`) counts as passed: `restore` answers `null`, listings leave it out, and the store logs a warning that names the subject, never the session id. Only `NULL` means never. The sweep compares in SQL and does not remove such a row on SQLite when the text sorts after the current date (`not a date`), or for a PostgreSQL `infinity` or a date after the year 275760; revoking the subject's sessions (`deleteBySubject`) deletes it. The store never writes such a value. To find and delete these rows on the session connection:

```sql
-- PostgreSQL
SELECT "Subject", "Expiration" FROM user_sessions WHERE NOT isfinite("Expiration") OR "Expiration" > '275760-09-13 00:00:00+00';
DELETE FROM user_sessions WHERE NOT isfinite("Expiration") OR "Expiration" > '275760-09-13 00:00:00+00';
-- MySQL
SELECT Subject, CAST(Expiration AS CHAR) FROM user_sessions WHERE CAST(Expiration AS CHAR) LIKE '____-00-%' OR CAST(Expiration AS CHAR) LIKE '____-__-00%';
DELETE FROM user_sessions WHERE CAST(Expiration AS CHAR) LIKE '____-00-%' OR CAST(Expiration AS CHAR) LIKE '____-__-00%';
-- SQLite (the SELECT; the DELETE takes the same WHERE)
SELECT Subject, Expiration FROM user_sessions WHERE Expiration IS NOT NULL
  AND NOT (typeof(Expiration) IN ('integer', 'real') AND abs(Expiration) <= 8640000000000)
  AND NOT (julianday(Expiration) IS NOT NULL AND date(substr(Expiration, 1, 10), '+0 days') = substr(Expiration, 1, 10))
  AND NOT (ltrim(Expiration, '-') GLOB '[0-9]*' AND ltrim(Expiration, '-') NOT GLOB '*[^0-9.]*' AND Expiration NOT GLOB '*.*.*' AND abs(CAST(Expiration AS REAL)) <= 8640000000000);
```

Setting `Expiration = NULL` instead of deleting makes the session never expire.

On SQLite, write an `Expiration` by hand only as the store does, as ISO text in UTC (`2030-01-02T03:04:05.000Z`). The store can read some other forms, such as a number of seconds, but SQLite compares them as text and can take the session for expired: `touch` of it then answers `false`.

### Unreadable `ImpersonatorId`, `ExternalKey` or `Tenant`

Revoking an impersonator (`deleteBySubject(admin, { includeImpersonations: true })`), an IdP logout (`deleteByExternalKey`) and the revocation of a tenant (`deleteByTenant`) select rows by equality on `ImpersonatorId`, `ExternalKey` and `Tenant`, so a value present but unreadable would leave the session live after its revocation. Such a session counts as expired, as an unreadable `Expiration` does, and the warning names the subject and the column: an `ImpersonatorId` that is not a principal key with a non-empty type and id (`''`, `user:`, `:admin`, `admin`, `42`, `user%x:admin`, a SQLite blob), or a SQLite blob in `ExternalKey` or `Tenant` (any text is a key). Only `NULL` means not impersonated, no IdP session or bound to no tenant. The revocation does not delete such a row, because it cannot tell whose it is; `deleteBySubject(subject)` does, and so does the sweep once the row's `Expiration` passes. These queries find such rows. Only SQLite can hold a blob in these columns.

```sql
-- PostgreSQL
SELECT "Subject", "ImpersonatorId" FROM user_sessions WHERE position(':' in "ImpersonatorId") <= 1 OR position(':' in "ImpersonatorId") = length("ImpersonatorId")
  OR position('%' in replace(replace(split_part("ImpersonatorId", ':', 1), '%25', '-'), '%3A', '-')) > 0;
-- MySQL
SELECT Subject, ImpersonatorId FROM user_sessions WHERE LOCATE(':', ImpersonatorId) <= 1 OR LOCATE(':', ImpersonatorId) = CHAR_LENGTH(ImpersonatorId)
  OR INSTR(REPLACE(REPLACE(SUBSTRING_INDEX(ImpersonatorId, ':', 1), '%25', '-'), '%3A', '-'), '%') > 0;
-- SQLite
SELECT Subject, ImpersonatorId FROM user_sessions WHERE typeof(ExternalKey) = 'blob' OR typeof(Tenant) = 'blob' OR typeof(ImpersonatorId) = 'blob'
  OR instr(ImpersonatorId, ':') <= 1 OR instr(ImpersonatorId, ':') = length(ImpersonatorId)
  OR instr(replace(replace(substr(ImpersonatorId, 1, instr(ImpersonatorId, ':')), '%25', '-'), '%3A', '-'), '%') > 0;
```

## Best practices

- Revoke through `SessionIssuer.revokeAll()`, not `DbSessionStore.deleteBySubject()`: the issuer converts the `except` handle to the storage key.
- With `authn.session.db.cleanupInterval: 0`, run the sweep from the [scheduled task](recipes/02-sweep-expired-sessions-from-a-scheduled-job.md) or call `cleanupExpired()` from a maintenance job.

## Patterns and antipatterns

```ts
// Don't: the store keys rows by sha256(rawId); a raw cookie value finds nothing.
const session = await store.restore(cookieValue);

// Do: the issuer hashes the id.
const session = await issuer.restore(cookieValue);
```

```ts
// Don't: a subclass resolve() that skips the base starts no sweep.
public async resolve() {
  await this.warmUp();
}

// Do
public async resolve() {
  await super.resolve();
  await this.warmUp();
}
```

## Examples

### Purge expired sessions from a nightly maintenance job

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { DbSessionStore } from '@spinajs/session-provider-db';

export async function purgeExpiredSessions(): Promise<string> {
  // resolves the Orm, which fails on pending migrations: run `npx spinajs migrate-up` first
  await DI.resolve(Orm);
  const store = await DI.resolve(DbSessionStore);
  const removed = await store.cleanupExpired();
  return `Removed ${removed} expired sessions`;
}
```

### List the sessions an operator opened while impersonating customers

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { DbSessionStore } from '@spinajs/session-provider-db';

export async function impersonatedBy(operatorUuid: string): Promise<string[]> {
  await DI.resolve(Orm);
  const store = await DI.resolve(DbSessionStore);
  const operator = { type: 'user', id: operatorUuid };

  const sessions = await store.listBySubject(operator, { includeImpersonations: true });

  return sessions.filter((s) => s.Impersonator?.id === operatorUuid).map((s) => `${s.Subject.type}:${s.Subject.id} until ${s.Expiration?.toISO() ?? 'never'}`);
}
```

## Related

- [Session table and migrations](02-session-table-and-migrations.md): the columns this store reads and writes.
- [Extending the session store](03-extending-the-session-store.md): subclassing and replacing it.
- [`@spinajs/authn-session`](../authn-session/README.md): ids, rotation, states and revocation, served by the issuer on top of this store.
- [Connections](../orm/01-connections.md): `db.Aliases` and `@Connection`.
