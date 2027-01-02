# Database throttle

`DbAuthnThrottle` is the `AuthnThrottle` for apps with several instances. It counts in `DbThrottleStore` of [`@spinajs/throttle`](../throttle/03-throttle-stores.md#dbthrottlestore), in the table `throttle`, so every instance sees the same counts and a restart forgets nothing. It never locks an account: a key only waits longer.

Importing this package imports `@spinajs/throttle/db` too. That registers `DbThrottleStore` as a `ThrottleStore`, so `@RateLimit` and `http.throttle` count in the same table unless `throttle.service` names another store.

The flow rules, key kinds and backoff formula are the same for every throttle and are described in [`@spinajs/authn` Throttling](../authn/05-throttling.md). This page covers what the database store adds.

## Where it runs in the authn flow

The throttle is resolved as `AuthnThrottle`, so every caller below gets `DbAuthnThrottle` once this package is imported and `authn.throttle.service` is unset.

| Caller | Flow | When it calls |
| --- | --- | --- |
| `DefaultAuthnService.authenticate()` ([`@spinajs/authn`](../authn/01-authentication-flow.md)) | `login` | Step 2: `attempt` before verification, or `peek` when every candidate is a per-request strategy; `attempt` again after such a failure. `succeed` on a successful login. |
| `DefaultAuthnService.completeMfa()` | `mfa` | `attempt` before the step verifies; `succeed` when it passes. |
| `DefaultAuthnService.reauthenticate()` | `reauth` | `attempt` before the check; `succeed` when it passes. |
| `LocalPasswordService` ([`@spinajs/authn-local`](../authn-local/README.md)) | `reset`, `reauth`, `mfa` | `requestReset`, `redeemReset`, `requestCode` and `redeemVerification` count `reset`; a password change counts `reauth`; `challengeCode` counts `mfa` on the account key. |
| `AuthnRegistrationController` ([`@spinajs/authn-http`](../authn-http/22-registration-route.md)) | `register` | `attempt` per address and per IP before the password policy runs; nothing is cleared. |
| `TotpService` ([`@spinajs/authn-totp`](../authn-totp/README.md)) | `mfa` | Confirming and disabling an enrolment. |
| `KeyRegistry` ([`@spinajs/authn-keys`](../authn-keys/README.md)) | `login` | Issuing a login challenge counts the client IP. |

## How it works

### Selection and setup

1. Importing `@spinajs/authn-orm` runs `@PerChildInstance()` and `@Injectable(AuthnThrottle)` on `DbAuthnThrottle`. It is registered under `AuthnThrottle` and as itself.
2. `DefaultAuthnService` takes the throttle named in `authn.throttle.service`. When the key is unset it takes the only registered throttle besides `MemoryAuthnThrottle`, which is `DbAuthnThrottle` once this package is imported.
3. `DbAuthnThrottle` injects `AuthnThrottleRows`, a `DbThrottleStore` of its own whose keys count as zero after `authn.throttle.resetAfterSeconds`. Without `throttle.secret` it throws `InvalidOption` when it is created, so the boot of the authn service fails, unless the app env is development or test. There the rows are keyed with a random key of the process, and one warning goes to the `throttle` logger.
4. `authn.throttle` and `throttle.secret` are read through `@Config`, from the configuration of the container that resolved the throttle. The flow rules are taken once, on the first `attempt`, `peek` or `succeed`; a later change of `authn.throttle` needs a restart.

### Attempt, `attempt(keys, flow, ctx)`

1. `StoreAuthnThrottle.attempt()` (from `@spinajs/authn`) checks the flow and `ctx.now`. `DbAuthnThrottle.nowMs()` accepts only a valid `Date` between the years 1000 and 9999; anything else throws `InvalidArgument`. `DbAuthnThrottle.checkKeys()` throws `InvalidArgument` for any key whose `value` is not a string, whether the flow uses that kind or not.
2. `Throttle` turns the keys into gate ids and counted ids, `authn.flow|kind|value`. The prefix keeps them apart from the flows of other services that use the store. `DbThrottleStore.rowKey(id)` gives the key of a row: base64url of HMAC-SHA256(`throttle.secret`, id).
3. Every 64th `DbThrottleStore.attempt()` of the store instance first runs `purge()`.
4. It reads the gate rows that delay now. If any does, it refuses with the longest wait and counts nothing.
5. It claims each gate in id order with a compare-and-set: an `UPDATE` that matches the attempt count it read, or an `INSERT` for a new key. A stale row (idle for `authn.throttle.resetAfterSeconds` and delaying nobody) counts as zero and is taken over.
6. A lost claim re-reads the delay of this gate and the gates still to claim. A delay refuses; otherwise the claim re-reads the row and tries again, up to 64 times. After 64 lost claims the attempt is refused with a 1-second wait.
7. When a later gate refuses, `undo()` restores the earlier claims in reverse order. Each restore matches the row exactly as this attempt wrote it; a row changed since keeps the count.
8. It counts each counted id (`account-ip`) with the same compare-and-set, up to 64 tries.
9. It resolves `{ allowed: true }`, or `{ allowed: false, retryAfterSeconds }` with `retryAfterSeconds` = max(1, ceil(wait / 1000)).

### Peek, `peek(keys, flow, ctx)`

1. With no gates it resolves `{ allowed: true, clean: true }` without a query.
2. Otherwise it runs one `SELECT` of the live gate rows (stale rows are left out) and writes nothing.
3. A row that delays refuses with the longest wait, as step 4 above. Otherwise it resolves `{ allowed: true, clean }`, where `clean` is true when no live row holds a gate. A clean peek lets `DefaultAuthnService` skip `succeed` for a token or key success: an attempt writes `account-ip` next to the `account` gate, so with no live gate row a success has nothing to lower or clear.

### Success, `succeed(keys, flow)`

1. `StoreAuthnThrottle.succeed()` takes "now" from `Date.now()`, not from a context.
2. For each lower rule, `DbThrottleStore.succeed()` deletes every live `by` row (`account-ip`) with a compare-and-set and keeps the largest count it deleted.
3. It subtracts that count from each target row (`ip`). At 0 it deletes the row; otherwise it sets the next allowed time from the row's last attempt with the new count.
4. It deletes the `clear` rows (`account`), except the ones step 2 already consumed.

### Purge, `DbThrottleStore.purge(nowMs?)`

1. It selects up to 500 keys that are idle for `throttle.resetAfterSeconds` and delay nobody, ordered by key. The purge of `AuthnThrottleRows` takes `authn.throttle.resetAfterSeconds`.
2. It deletes those keys under the same condition and resolves with the number deleted.

```mermaid
sequenceDiagram
  participant Service as DefaultAuthnService
  participant Throttle as DbAuthnThrottle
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

`DbAuthnThrottle` reads these keys from the `@spinajs/authn` schema. The schema fills `authn.throttle` in whole, so every key has its default.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.throttle.service` | `string` | unset | class name of a registered `AuthnThrottle` | Unset: the only throttle besides `MemoryAuthnThrottle`. Read by `DefaultAuthnService`. |
| `authn.throttle.login.account` | `BackoffParams` | `{ free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }` | `free` integer ≥ 0, `baseDelayMs` integer ≥ 1, `maxDelayMs` integer ≥ 1 | Backoff of the account key in the `login` flow. |
| `authn.throttle.login.ip` | `BackoffParams` | `{ free: 20, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | Backoff of the IP key in the `login` flow. |
| `authn.throttle.mfa.account` | `BackoffParams` | `{ free: 3, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | `mfa` flow, account key. |
| `authn.throttle.mfa.ip` | `BackoffParams` | `{ free: 20, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | `mfa` flow, IP key. |
| `authn.throttle.reset.account` | `BackoffParams` | `{ free: 1, baseDelayMs: 60000, maxDelayMs: 3600000 }` | as above | `reset` flow, account key. |
| `authn.throttle.reset.ip` | `BackoffParams` | `{ free: 5, baseDelayMs: 10000, maxDelayMs: 900000 }` | as above | `reset` flow, IP key. |
| `authn.throttle.register.account` | `BackoffParams` | `{ free: 3, baseDelayMs: 60000, maxDelayMs: 3600000 }` | as above | `register` flow, account key (`register:<email>`). |
| `authn.throttle.register.ip` | `BackoffParams` | `{ free: 10, baseDelayMs: 30000, maxDelayMs: 3600000 }` | as above | `register` flow, IP key. |
| `authn.throttle.reauth.account` | `BackoffParams` | `{ free: 3, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | `reauth` flow, account key. The flow has no IP key. |
| `authn.throttle.resetAfterSeconds` | `number` | `86400` | integer ≥ 1 | A key with no counted attempt for this long, and no running delay, counts as zero and may be purged. |
| `authn.throttle.global` | `BackoffParams \| null` | `null` | `null` or a backoff | One gate shared by every caller, per flow. Off by default. |
| `authn.throttle.maxRows` | | | | Read by `MemoryAuthnThrottle` only; `DbAuthnThrottle` ignores it. |
| `throttle.secret` | `string \| null` | unset | a secret reference, at least 32 characters | HMAC key of the row ids. Unset: a random key per process, refused at boot outside development and test. |

```ts
authn: {
  throttle: {
    service: 'DbAuthnThrottle',
    login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
    resetAfterSeconds: 86400,
  },
},
throttle: { secret: process.env.THROTTLE_SECRET },
```

### Constructor options

`new DbAuthnThrottle(params?)`. DI passes nothing. `params` is a fixed `ThrottleParams` for every flow, checked in the constructor; `authn.throttle` is not read then. Let DI build the throttle, as it injects the rows: `container.resolve(DbAuthnThrottle, [params])`.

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
| Throttle | `AuthnThrottle`, per child container; also registered as `DbAuthnThrottle` | `DbAuthnThrottle` when `authn-orm` is imported and `authn.throttle.service` is unset | `MemoryAuthnThrottle` (`@spinajs/authn`), any `StoreAuthnThrottle` subclass | Name another class in `authn.throttle.service`, or subclass `DbAuthnThrottle`. To use a store of another kind, extend `StoreAuthnThrottle` instead. |
| Rows | `AuthnThrottleRows`, per child container | `AuthnThrottleRows`, a `DbThrottleStore` | A subclass | Override the property `Rows` of your `DbAuthnThrottle` subclass with `@Autoinject(YourRows)`. |

### `DbAuthnThrottle` members

| Member | Visibility | Meaning |
| --- | --- | --- |
| `attempt(keys, flow, ctx)`, `peek(keys, flow, ctx)`, `succeed(keys, flow)` | public | The `AuthnThrottle` contract and `peek`, from `StoreAuthnThrottle`. |
| `params` | public getter | The constructor's `params`, else the value of `authn.throttle`. |
| `store()`, `keyId()`, `checkKeys()`, `nowMs()`, `throttleName` | protected | `StoreAuthnThrottle` seams; see [`packages/authn/src/throttle/README.md`](../../packages/authn/src/throttle/README.md). |
| `Rows`, `ConfiguredParams` | protected | `@Autoinject(AuthnThrottleRows)`, `@Config('authn.throttle')`. |

### Throttle: custom implementation

Subclass `DbAuthnThrottle` to keep the configuration, the flow rules and the rows. Register the subclass under `AuthnThrottle` and name it in `authn.throttle.service`: with two throttles besides `MemoryAuthnThrottle` registered, an unset key fails the boot.

```ts sample
import { DbAuthnThrottle } from '@spinajs/authn-orm';
import { AuthnThrottle } from '@spinajs/authn/contracts';
import type { AuthnContext, ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';
import { Injectable, PerChildInstance } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';

/** Reports every refused attempt. Name it in config: authn.throttle.service = 'ReportingDbThrottle'. */
@PerChildInstance()
@Injectable(AuthnThrottle)
export class ReportingDbThrottle extends DbAuthnThrottle {
  @Logger('login-throttle')
  protected Log: Log;

  public override async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    const verdict = await super.attempt(keys, flow, ctx);
    if (!verdict.allowed) this.Log.warn(`${flow}: refused for ${verdict.retryAfterSeconds}s`);
    return verdict;
  }
}
```

## Important behaviour

- Every time decision compares in SQL against a time computed in Node: `ctx.now` in `attempt` and `peek`, `Date.now()` in `succeed`. SQL `now()` is never used. Instances with skewed clocks therefore disagree by that skew.
- Writes are compare-and-set statements without a transaction, because the SQLite driver shares one handle. A lost race only throttles more: a missed undo keeps the count, and a lost success subtracts less.
- Of N parallel attempts on a fresh key, exactly `free` pass; each later delay slot lets one through.
- A delaying row whose datetime does not read back still delays, for 1 second (fail closed).
- The store injects the `Orm`, so resolving the throttle resolves the `Orm` and binds the model. The rows live on the `default` connection; there is no per-throttle connection.
- The purge runs on every 64th `attempt` of a store instance and deletes at most 500 rows. `peek` and `succeed` never purge. Call `DbThrottleStore.purge()` from a job when attempts are rare and the table must stay small.
- Logins and rate limits share the table, and each purges by its own idle time. Keep `throttle.resetAfterSeconds` at least as long as `authn.throttle.resetAfterSeconds` (both are a day by default), or the rate limits purge idle login rows early.
- With `throttle.secret` unset in development and test, rows are keyed with a random key of the process. They are not shared with other instances and are orphaned by a restart.
- A row's `last_attempt_at` takes the caller's "now", not the later of the stored and the new value.
- Rows carry no run number. A success subtracts every `account-ip` count it consumes, also one older than the current `ip` run.
- `datetime` keeps whole seconds on MySQL and about 3 ms on MSSQL. An undo may then miss, which keeps the extra count, and a `baseDelayMs` below one second is not supported there.

## Best practices

- Set `throttle.secret` in every deployment, to the same value in every process that throttles: rows keyed with another secret never meet.
- Keep `MemoryAuthnThrottle` for tests and single-instance development; behind a load balancer each instance would count apart.
- Purge in a loop from a maintenance job when the login rate is low; each call deletes at most 500 rows.

## Patterns and antipatterns

```ts
// Don't: a second registered throttle besides the memory one makes the unset key ambiguous; boot fails
@Injectable(AuthnThrottle)
export class ReportingDbThrottle extends DbAuthnThrottle {}
authn: { throttle: {} }

// Do: name the throttle the service should take
authn: { throttle: { service: 'ReportingDbThrottle' } }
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
import { DbAuthnThrottle } from '@spinajs/authn-orm';
import type { IContainer } from '@spinajs/di';

export async function retryAfterSixthAttempt(container: IContainer, login: string): Promise<number> {
  const throttle = await container.resolve(DbAuthnThrottle);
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
