# Throttle stores

A `ThrottleStore` keeps the counts. The same store serves the growing waits of [`Throttle`](01-throttle.md) and the fixed windows of [`@RateLimit` and `http.throttle`](../http/18-throttling.md). `MemoryThrottleStore` keeps them in the process, `DbThrottleStore` in a table that every process shares; for anything else write a store of your own.

## Which store is used

Every user of a store picks it with `@AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)`, when it is created:

1. `throttle.service` names the class of a registered store: that one. A name nobody registered stops the start.
2. Unset, and only `MemoryThrottleStore` is registered: that one.
3. Unset, and one more store is registered: the other one. Registering a shared store is enough.
4. Unset, and several more are registered: the start stops and names them. Set `throttle.service`.
5. Unset, and a store is registered as a value or by a factory without a name (`DI.register(() => new RedisThrottleStore(client)).as(ThrottleStore)`): the start stops too, as such a store cannot be chosen. Register a class or a named function.

```ts
export default {
  throttle: {
    service: 'RedisThrottleStore',
    resetAfterSeconds: 86_400,
  },
};
```

## The contract

| Method | Called by | Must do |
| --- | --- | --- |
| `attempt(flow, gates, counted, nowMs)` | `Throttle.attempt` | Atomically: if any gate's row has a running delay, return `{ allowed: false, retryAfterSeconds }` with the longest remaining wait (at least 1) and count nothing. Otherwise count every gate (attempt `n + 1`, next allowed time `nowMs + backoffDelayMs(backoff, n + 1)`) and every `counted` id, and return `{ allowed: true }` |
| `peek(flow, gates, nowMs)` | `Throttle.peek` | The same delay check, counting nothing. Allowed: `{ allowed: true, clean }`, where `clean` says that no live row holds any of the gates, so the caller may skip `succeed` |
| `succeed(flow, lower, clear, nowMs)` | `Throttle.succeed`, once per success | For each `lower` rule in order: consume (delete) its `by` rows, lower each target by the **largest** count among them; a target at 0 is deleted, otherwise its delay is recomputed from its last attempt with its own backoff. Then delete the `clear` rows and end any full-table refusal for that flow |
| `increment(key, windowSeconds)` | `@RateLimit`, `http.throttle` | Count one request on `key` and return `{ count, resetAt }`: the count includes this request, `resetAt` is epoch milliseconds. The first request opens the window, a request after its end opens the next one |

`ThrottleGate` is `{ id, backoff: BackoffParams }`; `ThrottleLower` is `{ targets: ThrottleGate[], by: string[] }`.

- **Hash every id and window key.** They hold logins, addresses and session ids in clear. The store never keeps one as given; `hmacSha256` of `@spinajs/util/crypto` with a secret does it.
- **Atomicity.** Two parallel calls must not both pass a check only one may pass: of N parallel attempts on a fresh key exactly `free` pass, then one per delay slot; of N parallel increments at most `limit` read a count of `limit` or less. A store may only err towards more throttling.
- **No locking.** A key never becomes permanently blocked; it only waits longer.
- **Flows.** Ids hold the flow (the default `keyId` adds it), so a store may ignore the `flow` argument. Everything that uses one store shares its flow names: two services with a flow `login` count in the same rows.
- **Expiry.** A row with no counted attempt for `throttle.resetAfterSeconds` and no running delay is as good as absent, and the store may delete it. A running delay is never cut short by idle time.
- **`succeed` without interleaving.** Apply it in one step where the store can (memory, a Lua script). Otherwise go row by row with compare-and-set: a lost race must only leave a row higher, never lower.
- **`lower` and runs.** A store that can tell a `by` row began after its target (`MemoryThrottleStore` compares runs) subtracts only those rows; one that cannot subtracts the largest count it consumed.
- **Failures reject.** Do not answer "allowed" when the store is down: the callers refuse the request then.

## `MemoryThrottleStore`

- One [`KeyedBackoff`](02-keyed-backoff.md) table per flow, made on its first use, and one table of windows. No method awaits, so each call is atomic.
- Ids are keyed by an HMAC under a random secret of the instance: nothing readable is kept, and two instances key one id apart.
- A flow's table holds `throttle.maxRows` rows. A full one evicts rows that delay nobody; when every row delays someone it refuses attempts that need a new row and logs a warning.
- There are at most `throttle.maxRows` windows in all. One more forgets the oldest, with a warning once, so a flood of new addresses gives an old client a fresh window early instead of refusing new ones.
- Ended windows go on their next request, and in a sweep every 10,000 increments (`MemoryThrottleStore.SWEEP_INTERVAL`).
- Counts are per process: with N processes the real limit is N times as high, and a restart forgets them.

`table(flow)` gives a flow's table and `rowKey(id)` the key it holds an id under, for tests and diagnostics. A subclass may override `createTable(flow)` to give a flow other limits.

## `DbThrottleStore`

`@spinajs/throttle/db` keeps the counts of every process in the table `throttle` of the `default` connection. It needs `@spinajs/orm` and a driver, which `@spinajs/throttle` does not install.

1. Import it once in a module the application loads at start: `import '@spinajs/throttle/db';`. That registers the store, its model and the migration `Throttle_2027_01_01_00_00_00`, and with `throttle.service` unset the store is used. `@spinajs/authn-orm` imports it for you.
2. Set `throttle.secret`, at least 32 characters, to the same value in every process. Without it the store refuses to start outside development and test; there it logs a warning and keys its rows with a random secret of the process.
3. Apply the migration before the application starts: [`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations).

| Column | Type | Meaning |
| --- | --- | --- |
| `k` | `varchar(255)`, primary key | Base64url HMAC-SHA256 of the id under `throttle.secret`. No login or address is stored |
| `attempts` | `int` | Counted attempts, or the requests of the window |
| `last_attempt_at` | `datetime` | The last counted attempt or request |
| `next_allowed_at` | `datetime` | End of the running wait, or of the window |

The index `throttle_last_attempt` on `last_attempt_at` serves the purge. With `Replicas` on the connection, every count is read on the primary.

- **No transactions.** Each count is one conditional statement, repeated when another process changed the row first, 64 times at most; then the attempt or request is refused for a second.
- **Parallel requests may read a count that includes each other.** Of 6 at once under a limit of 5, more than one may read 6 and get 429. More than the limit pass only at the end of a window: a request still in flight there may read the low count of the next one.
- **A request costs statements**: three for a new key, two for a known one. A route with much anonymous traffic may be better off with `throttle.service: 'MemoryThrottleStore'`, which then also rules every other rate limit.
- **Old rows.** Every 64th `attempt` or `increment` of a store deletes up to 500 rows that are idle for `throttle.resetAfterSeconds` and delay nobody. `purge()` does one such batch and returns how many went: call it until it returns 0 in a nightly job when the table must stay small.
- **When the database is down, or the table is missing** (`db.MigrationCheck` at `'warn'` or `'off'`), every route with a limit answers an error, as the callers refuse what they cannot count.
- **MySQL and MSSQL** keep whole seconds and about 3 ms, so a window may end that much early, and a `baseDelayMs` below one second is not supported there. They are checked as compiled SQL only; SQLite and PostgreSQL run in the tests.
- `rowKey(id)` gives the key of a row. A store lives per child container that resolves it (`@PerChildInstance`), and reads that container's configuration.

## Write a shared store

This store keeps rows in a remote key-value service and makes each call atomic with an exclusive section of that service. In Redis each section is one Lua script over a hash per row, with `PEXPIREAT` at the row's end; on Redis Cluster all keys of one call need one hash slot. With SQL it is a transaction, or compare-and-set statements.

```ts sample
import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { ThrottleStore } from '@spinajs/throttle';
import type { KeyedBackoffVerdict, ThrottleGate, ThrottleLower, ThrottlePeekVerdict, ThrottleWindow } from '@spinajs/throttle';
import { backoffDelayMs } from '@spinajs/util';
import { hmacSha256 } from '@spinajs/util/crypto';

interface Row {
  attempts: number;
  lastMs: number;
  /** When the next attempt may come; for a window, its end. */
  nextMs: number;
}

/** What the store needs from the remote service. Register your client as `SharedKv`. */
export abstract class SharedKv {
  /** Runs `work` while no other process is in a section. */
  public abstract exclusive<R>(work: () => Promise<R>): Promise<R>;
  public abstract get(id: string): Promise<Row | undefined>;
  public abstract set(id: string, row: Row, expireAtMs: number): Promise<void>;
  public abstract del(id: string): Promise<void>;
}

@Singleton()
@Injectable(ThrottleStore)
export class SharedKvThrottleStore extends ThrottleStore {
  @Autoinject(SharedKv)
  protected Kv: SharedKv;

  @Config('throttle.resetAfterSeconds')
  protected ResetAfterSeconds: number;

  @Config('throttle.secret')
  protected Secret: string;

  public attempt(_flow: string, gates: readonly ThrottleGate[], counted: readonly string[], nowMs: number): Promise<KeyedBackoffVerdict> {
    return this.Kv.exclusive(async () => {
      const verdict = await this.peek(_flow, gates, nowMs);
      if (!verdict.allowed) return verdict;
      for (const { id, backoff } of gates) {
        const attempts = ((await this.live(id, nowMs))?.attempts ?? 0) + 1;
        await this.write(id, { attempts, lastMs: nowMs, nextMs: nowMs + backoffDelayMs(backoff, attempts) });
      }
      for (const id of counted) {
        const attempts = ((await this.live(id, nowMs))?.attempts ?? 0) + 1;
        await this.write(id, { attempts, lastMs: nowMs, nextMs: 0 });
      }
      return { allowed: true };
    });
  }

  public async peek(_flow: string, gates: readonly ThrottleGate[], nowMs: number): Promise<ThrottlePeekVerdict> {
    const rows = (await Promise.all(gates.map(({ id }) => this.live(id, nowMs)))).filter((row) => row !== undefined);
    const waitMs = Math.max(0, ...rows.map((row) => row.nextMs - nowMs));
    return waitMs > 0 ? { allowed: false, retryAfterSeconds: Math.ceil(waitMs / 1000) } : { allowed: true, clean: rows.length === 0 };
  }

  public succeed(_flow: string, lower: readonly ThrottleLower[], clear: readonly string[], nowMs: number): Promise<void> {
    return this.Kv.exclusive(async () => {
      for (const { targets, by } of lower) {
        const spent = Math.max(0, ...(await Promise.all(by.map(async (id) => (await this.Kv.get(this.rowKey(id)))?.attempts ?? 0))));
        for (const id of by) await this.Kv.del(this.rowKey(id));
        for (const { id, backoff } of targets) {
          const row = await this.live(id, nowMs);
          if (!row) continue;
          const attempts = row.attempts - spent;
          if (attempts <= 0) await this.Kv.del(this.rowKey(id));
          else await this.write(id, { attempts, lastMs: row.lastMs, nextMs: row.lastMs + backoffDelayMs(backoff, attempts) });
        }
      }
      for (const id of clear) await this.Kv.del(this.rowKey(id));
    });
  }

  public increment(key: string, windowSeconds: number): Promise<ThrottleWindow> {
    return this.Kv.exclusive(async () => {
      const now = Date.now();
      const id = this.rowKey(key);
      const open = await this.Kv.get(id);
      const window = open && open.nextMs > now ? { ...open, attempts: open.attempts + 1 } : { attempts: 1, lastMs: now, nextMs: now + windowSeconds * 1000 };
      await this.Kv.set(id, window, window.nextMs);
      return { count: window.attempts, resetAt: window.nextMs };
    });
  }

  private rowKey(id: string): string {
    return `throttle:${hmacSha256(this.Secret, id, 'base64url')}`;
  }

  private async live(id: string, nowMs: number): Promise<Row | undefined> {
    const row = await this.Kv.get(this.rowKey(id));
    return row && (row.nextMs > nowMs || nowMs - row.lastMs < this.ResetAfterSeconds * 1000) ? row : undefined;
  }

  private write(id: string, row: Row): Promise<void> {
    return this.Kv.set(this.rowKey(id), row, Math.max(row.lastMs + this.ResetAfterSeconds * 1000, row.nextMs));
  }
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ThrottleStore` (abstract) | Class `ThrottleStore`, picked by `throttle.service` | `MemoryThrottleStore`, a singleton | `DbThrottleStore` of `@spinajs/throttle/db`, your own | `@Injectable(ThrottleStore)` on your class, imported before the users of a store resolve |
| A flow's table | Method `createTable(flow)` of `MemoryThrottleStore` | `new KeyedBackoff(...)` with the `throttle` limits | A `KeyedBackoff` with other limits | Subclass `MemoryThrottleStore` |

## Important behaviour

- `Throttle` checks every argument before it calls the store, so a store receives known flows, a finite `nowMs` and string ids.
- `Throttle.succeed` calls the store even with empty `lower` and `clear`: treat it as the signal to end a full-table refusal.
- `succeed` applies `lower` before `clear`, so a `by` id listed in `clear` still counts.
- A user of a store that only needs growing waits may take `Pick<ThrottleStore, 'attempt' | 'peek' | 'succeed'>`, as `Throttle` does.

## Best practices

- Test your store with a burst: `Promise.all` of `free + 5` attempts on a fresh key must allow exactly `free`, and of 20 parallel increments the next one must read 21.
- In `attempt`, `peek` and `succeed` compare times against the `nowMs` you are given, never the clock of the database.

## Related

- [Throttle](01-throttle.md): the rules that call the store.
- [Rate limits](../http/18-throttling.md): the windows that call `increment`.
- [`@spinajs/authn-orm`](../authn-orm/01-throttle.md): the login throttle on `DbThrottleStore`.
