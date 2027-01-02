# Database throttle

With this package imported, [`AuthnThrottle`](../authn/05-throttling.md) counts in a database table, so every instance of the application sees the same counts and a restart forgets nothing. It never locks an account: a key only waits longer.

Importing `@spinajs/authn-orm` imports `@spinajs/throttle/db`. That registers [`DbThrottleStore`](../throttle/03-throttle-stores.md#dbthrottlestore) as a `ThrottleStore`, and with `throttle.service` unset it is the store of the login throttle, of `@RateLimit` and of `http.throttle`.

The flow rules, key kinds and backoff formula do not depend on the store and are described in [`@spinajs/authn` Throttling](../authn/05-throttling.md). This page covers what happens in the database.

## Where it runs in the authn flow

| Caller | Flow | When it calls |
| --- | --- | --- |
| `DefaultAuthnService.authenticate()` ([`@spinajs/authn`](../authn/01-authentication-flow.md)) | `login` | Step 2: `attempt` before verification, or `peek` when every candidate is a per-request strategy; `attempt` again after such a failure. `succeed` on a successful login. |
| `DefaultAuthnService.completeMfa()` | `mfa` | `attempt` before the step verifies; `succeed` when it passes. |
| `DefaultAuthnService.reauthenticate()` | `reauth` | `attempt` before the check; `succeed` when it passes. |
| `LocalPasswordService` ([`@spinajs/authn-local`](../authn-local/README.md)) | `reset`, `reauth` | `requestReset`, `redeemReset`, `requestCode` and `redeemVerification` count `reset`; a password change counts `reauth`. |
| `AuthnRegistrationController` ([`@spinajs/authn-http`](../authn-http/22-registration-route.md)) | `register` | `attempt` per address and per IP before the password policy runs; nothing is cleared. |
| `TotpService` ([`@spinajs/authn-totp`](../authn-totp/README.md)) | `mfa` | Confirming and disabling an enrolment. |
| `KeyRegistry` ([`@spinajs/authn-keys`](../authn-keys/README.md)) | `login` | Issuing a login challenge counts the client IP. |

## How it works

### Selection and setup

1. `AuthnThrottle` injects the store that `throttle.service` names. When the key is unset it takes the only registered store besides `MemoryThrottleStore`, which is `DbThrottleStore` once this package is imported.
2. Without `throttle.secret` the store throws `InvalidOption` when it is created, so the boot of the authn service fails, unless the app env is development or test. There the rows are keyed with a random key of the process, and one warning goes to the `throttle` logger.
3. `authn.throttle` and the section `throttle` are read through `@Config`, from the configuration of the container that resolved the throttle. The flow rules are taken once, when the throttle is created; a later change of `authn.throttle` needs a restart.

### Attempt, `attempt(keys, flow, ctx)`

1. `AuthnThrottle.attempt()` checks the flow, `ctx.now` and the keys the flow uses. An invalid `Date`, an unknown flow or a key whose `value` is not a string throws `InvalidArgument`.
2. `Throttle` turns the keys into gate ids and counted ids, `authn.flow|kind|value`. The prefix keeps them apart from the flows of other services that use the store. `DbThrottleStore.rowKey(id)` gives the key of a row: base64url of HMAC-SHA256(`throttle.secret`, id).
3. Every 64th `DbThrottleStore.attempt()` of the store instance first runs `purge()`.
4. It reads the gate rows that delay now. If any does, it refuses with the longest wait and counts nothing.
5. It claims each gate in id order with a compare-and-set: an `UPDATE` that matches the attempt count it read, or an `INSERT` for a new key. A stale row (idle for `throttle.resetAfterSeconds` and delaying nobody) counts as zero and is taken over.
6. A lost claim re-reads the delay of this gate and the gates still to claim. A delay refuses; otherwise the claim re-reads the row and tries again, up to 64 times. After 64 lost claims the attempt is refused with a 1-second wait.
7. When a later gate refuses, `undo()` restores the earlier claims in reverse order. Each restore matches the row exactly as this attempt wrote it; a row changed since keeps the count.
8. It counts each counted id (`account-ip`) with the same compare-and-set, up to 64 tries.
9. It resolves `{ allowed: true }`, or `{ allowed: false, retryAfterSeconds }` with `retryAfterSeconds` = max(1, ceil(wait / 1000)).

### Peek, `peek(keys, flow, ctx)`

1. With no gates it resolves `{ allowed: true, clean: true }` without a query.
2. Otherwise it runs one `SELECT` of the live gate rows (stale rows are left out) and writes nothing.
3. A row that delays refuses with the longest wait, as step 4 above. Otherwise it resolves `{ allowed: true, clean }`, where `clean` is true when no live row holds a gate. A clean peek lets `DefaultAuthnService` skip `succeed` for a token or key success: an attempt writes `account-ip` next to the `account` gate, so with no live gate row a success has nothing to lower or clear.

### Success, `succeed(keys, flow)`

1. `AuthnThrottle.succeed()` takes "now" from `Date.now()`, not from a context.
2. For each lower rule, `DbThrottleStore.succeed()` deletes every live `by` row (`account-ip`) with a compare-and-set and keeps the largest count it deleted.
3. It subtracts that count from each target row (`ip`). At 0 it deletes the row; otherwise it sets the next allowed time from the row's last attempt with the new count.
4. It deletes the `clear` rows (`account`), except the ones step 2 already consumed.

### Purge, `DbThrottleStore.purge(nowMs?)`

1. It selects up to 500 keys that are idle for `throttle.resetAfterSeconds` and delay nobody, ordered by key.
2. It deletes those keys under the same condition and resolves with the number deleted.

```mermaid
sequenceDiagram
  participant Service as DefaultAuthnService
  participant Throttle as AuthnThrottle
  participant Store as DbThrottleStore
  participant Db as throttle
  Service->>Throttle: attempt(keys, 'login', ctx)
  Throttle->>Store: attempt(flow, gates, counted, nowMs)
  Store->>Store: rowKey() per id
  Store->>Db: SELECT delaying gate rows
  alt a gate delays
    Store-->>Service: allowed false, retryAfterSeconds
  else
    Store->>Db: CAS UPDATE or INSERT per gate
    Store->>Db: CAS per counted id
    Store-->>Service: allowed true
  end
  Service->>Throttle: succeed(keys, 'login')
  Throttle->>Store: succeed(flow, lower, clear, Date.now())
  Store->>Db: CAS DELETE and UPDATE
```

## Configuration

The limits are the keys of [`authn.throttle`](../authn/05-throttling.md#configuration). The store reads the section `throttle`:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `throttle.service` | `string` | unset | class name of a registered `ThrottleStore` | Unset: the only store besides `MemoryThrottleStore`. |
| `throttle.secret` | `string \| null` | unset | a secret reference, at least 32 characters | HMAC key of the row ids. Unset: a random key per process, refused at boot outside development and test. |
| `throttle.resetAfterSeconds` | `integer` | `86400` | at least 1 | A key with no counted attempt for this long, and no running delay, counts as zero and may be purged. |

```ts
authn: {
  throttle: {
    login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
  },
},
throttle: { secret: process.env.THROTTLE_SECRET },
```

## Schema

The rows live in `throttle`, which the migration `Throttle_2027_01_01_00_00_00` of `@spinajs/throttle/db` creates on the `default` connection. Rate limits keep their windows there too.

| Column | Type | Meaning |
| --- | --- | --- |
| `k` | `varchar(255)`, primary key | base64url(HMAC-SHA256(`throttle.secret`, `authn.flow\|kind\|value`)). No login or address is stored. |
| `attempts` | `int` | Counted attempts in the current run. |
| `last_attempt_at` | `datetime` | Time of the last counted attempt, from the caller's `ctx.now`. |
| `next_allowed_at` | `datetime` | The key delays every attempt before this time. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Throttle | `AuthnThrottle`, per child container | `AuthnThrottle` of `@spinajs/authn` | | Extend it; see [AuthnThrottle: custom implementation](../authn/05-throttling.md#authnthrottle-custom-implementation). |
| Store | `ThrottleStore`, picked by `throttle.service` | `DbThrottleStore`, per child container | `MemoryThrottleStore`, a store of your own | Name another class in `throttle.service`. It then also serves the rate limits. |

## Important behaviour

- Every time decision compares in SQL against a time computed in Node: `ctx.now` in `attempt` and `peek`, `Date.now()` in `succeed`. SQL `now()` is never used. Instances with skewed clocks therefore disagree by that skew.
- Writes are compare-and-set statements without a transaction, because the SQLite driver shares one handle. A lost race only throttles more: a missed undo keeps the count, and a lost success subtracts less.
- Of N parallel attempts on a fresh key, exactly `free` pass; each later delay slot lets one through.
- A delaying row whose datetime does not read back still delays, for 1 second (fail closed).
- The store injects the `Orm`, so resolving the throttle resolves the `Orm` and binds the model. The rows live on the `default` connection; there is no per-throttle connection.
- The purge runs on every 64th `attempt` of a store instance and deletes at most 500 rows. `peek` and `succeed` never purge. Call `DbThrottleStore.purge()` from a job when attempts are rare and the table must stay small.
- Logins and rate limits share the table and its idle time, `throttle.resetAfterSeconds`.
- With `throttle.secret` unset in development and test, rows are keyed with a random key of the process. They are not shared with other instances and are orphaned by a restart.
- A row's `last_attempt_at` takes the caller's "now", not the later of the stored and the new value.
- Rows carry no run number. A success subtracts every `account-ip` count it consumes, also one older than the current `ip` run.
- `datetime` keeps whole seconds on MySQL and about 3 ms on MSSQL. An undo may then miss, which keeps the extra count, and a `baseDelayMs` below one second is not supported there.

## Best practices

- Set `throttle.secret` in every deployment, to the same value in every process that throttles: rows keyed with another secret never meet.
- Keep `throttle.service: 'MemoryThrottleStore'` for tests and single-instance development; behind a load balancer each instance would count apart.
- Purge in a loop from a maintenance job when the login rate is low; each call deletes at most 500 rows.

## Patterns and antipatterns

```ts
// Don't: a second shared store makes the unset key ambiguous; boot fails
@Injectable(ThrottleStore)
export class RedisThrottleStore extends ThrottleStore {}
throttle: {}

// Do: name the store to count in
throttle: { service: 'RedisThrottleStore' }
```

```ts
// Don't: a secret of its own per process; instances never share counts
throttle: { secret: randomBytes(32).toString('hex') }

// Do: one secret reference of 32+ characters for every instance
throttle: { secret: process.env.THROTTLE_SECRET }
```

## Examples

### Purge idle throttle rows from a nightly job

```ts sample
import { DI } from '@spinajs/di';
import { DbThrottleStore } from '@spinajs/throttle/db';

export async function purgeIdleThrottleRows(): Promise<number> {
  const store = await DI.resolve(DbThrottleStore);
  let removed = 0;
  for (let batch = await store.purge(); batch > 0; batch = await store.purge()) {
    removed += batch;
  }
  return removed;
}
```

### Check the login backoff in an integration test

Resolve the throttle from the container of a test app with a [migrated database](../testing/06-orm-databases.md). Its env is `test`, so `throttle.secret` may stay unset. The default `login.account` backoff lets 5 attempts through; the sixth at the same instant waits 1 second.

```ts sample
import '@spinajs/authn-orm';
import { AuthnThrottle } from '@spinajs/authn/throttle';
import type { IContainer } from '@spinajs/di';

export async function retryAfterSixthAttempt(container: IContainer, login: string): Promise<number> {
  const throttle = await container.resolve(AuthnThrottle);
  const ctx = { now: new Date('2026-01-01T00:00:00Z'), purpose: 'login' as const };
  const keys = [{ kind: 'account', value: login }];

  for (let i = 0; i < 5; i++) {
    await throttle.attempt(keys, 'login', ctx);
  }
  const sixth = await throttle.attempt(keys, 'login', ctx);

  return sixth.allowed ? 0 : sixth.retryAfterSeconds; // 1
}
```

## Related

- [`@spinajs/authn` Throttling](../authn/05-throttling.md): key kinds, the backoff formula, per-request strategies and the `account-ip` rule.
- [`@spinajs/authn-local`](../authn-local/README.md), [`@spinajs/authn-totp`](../authn-totp/README.md), [`@spinajs/authn-keys`](../authn-keys/README.md): the strategy packages that count into this throttle.
- [`@spinajs/throttle`](../throttle/README.md): the [contract](../throttle/03-throttle-stores.md#the-contract) that `DbThrottleStore` implements, and the store itself.
- [Models and schema](07-models-and-schema.md): the `default` connection and driver gaps.
- [Login history](06-audit-sink.md): authentication events are recorded by `@spinajs/audit-authn`. `throttle.secret` keys only the throttle rows; recorded events are hashed with `audit.hashKey.secret`.
