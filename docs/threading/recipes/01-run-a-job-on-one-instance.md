# Run a job on one instance only

Your app runs on several servers or pods, and a nightly export, an import or a cleanup must not run on more than one of them at a time. Take a named mutex before the job: the instance that gets it runs the job, the others skip it. A lease (`ttl`) with a heartbeat frees the lock when an instance crashes, and tells a running job when it lost the lock.

## When to use

- A scheduled job fires on every replica, but the work must happen once.
- An import or a migration step must never run twice in parallel.
- A long job must stop when another instance has taken over its lock.

## What you need

- Packages: `@spinajs/threading`, `@spinajs/orm-threading`
- A database connection all instances share, with the `__mutex__` migrations applied. See [Mutex table and migration](../../orm-threading/03-mutex-table-and-migration.md).
- `Configuration` and `Orm` resolved before the first lock. In a SpinaJS app the bootstrap does this.

## Steps

1. Register `OrmMutex` as the `Mutex` backend once, in your bootstrap module.
2. Pick a lock name per job (at most 32 characters) and a `ttl` longer than one heartbeat.
3. Call `mutex_acquire()` and check `Locked`. `false` means another instance holds the lock: skip the job.
4. While the job runs, call `mutex_renew()` every `ttl / 3`. When it returns `false`, the lock expired and may belong to someone else: stop the job.
5. Release in `finally` with the same options object.

```ts sample
import { DI } from '@spinajs/di';
import { Mutex, MutexLockOptions, mutex_acquire, mutex_release, mutex_renew } from '@spinajs/threading';
import { OrmMutex } from '@spinajs/orm-threading';

DI.register(OrmMutex).as(Mutex);

type Exclusive<T> = { ran: true; result: T } | { ran: false; heldBy: string };

export async function runExclusive<T>(
  options: MutexLockOptions & { ttl: number },
  work: (lockLost: AbortSignal) => Promise<T>,
): Promise<Exclusive<T>> {
  const lock = await mutex_acquire(options);
  if (!lock.Locked) {
    return { ran: false, heldBy: lock.Mutex.Holder };
  }

  const lost = new AbortController();
  const heartbeat = setInterval(() => {
    mutex_renew(options).then(
      (held) => {
        if (!held) {
          lost.abort(new Error(`lock ${options.Name} was taken over`));
        }
      },
      (err: unknown) => lost.abort(err),
    );
  }, options.ttl / 3);

  try {
    return { ran: true, result: await work(lost.signal) };
  } finally {
    clearInterval(heartbeat);
    await mutex_release(options);
  }
}

export async function nightlyInvoiceExport(batches: number[][], exportBatch: (ids: number[]) => Promise<void>) {
  const outcome = await runExclusive({ Name: 'nightly-invoice-export', ttl: 60_000 }, async (lockLost) => {
    let exported = 0;
    for (const batch of batches) {
      lockLost.throwIfAborted();
      await exportBatch(batch);
      exported += batch.length;
    }
    return exported;
  });

  if (!outcome.ran) {
    console.log(`export skipped, running on ${outcome.heldBy}`);
  }
  return outcome;
}
```

## How it works

1. `mutex_acquire()` resolves the registered `Mutex` and calls `OrmMutex.acquire()`. It creates the `__mutex__` row when missing, then runs one conditional `UPDATE` that takes the row only when it is unlocked, already held by this holder, or expired. Of two racing instances, only one changes the row.
2. No `Holder` is passed, so `OrmMutex` uses `threading.mutex.holder`, or `processIdentity()` when that is empty: `<host>:<pid>:<random>`, one per process. Each replica is its own holder.
3. With `ttl`, the row gets `LockedUntil = now + ttl` on the database clock. `mutex_renew()` moves it forward only while the row still has this holder and is locked.
4. After a crash nobody renews, so the lock expires and the next `acquire()` on any instance takes it over.
5. `mutex_release()` unlocks the row only for the same `Name` and `Holder`.

Details: [Named mutex](../01-named-mutex.md), [Database mutex](../../orm-threading/01-database-mutex.md#important-behaviour).

```mermaid
sequenceDiagram
  participant A as Instance A
  participant B as Instance B
  participant DB as __mutex__ table
  A->>DB: acquire nightly-invoice-export
  DB-->>A: Locked true
  B->>DB: acquire nightly-invoice-export
  DB-->>B: Locked false, Holder is A
  loop every ttl / 3
    A->>DB: renew
  end
  A->>DB: release
```

## Variations

- **Set the lease in config.** Leave `ttl` out of the options and set `threading.mutex.ttl` (ms) for every lock that does not pass one. `0`, the default, never expires. See [Database mutex configuration](../../orm-threading/01-database-mutex.md#configuration).

  ```ts
  this.Config = _.merge(this.Config, {
    threading: { mutex: { ttl: 5 * 60 * 1000 } },
  });
  ```

- **Wait instead of skipping.** `mutex_wait(name, timeout)` resolves `true` once the lock is free, `false` after `timeout` ms. Acquire again after it and check `Locked`: another instance can win in between. `OrmMutex` polls every `threading.mutex.checkInterval` ms (default `500`).
- **One lock per entity.** Put the key in the name, `sync-${warehouseId}`, so different warehouses sync in parallel and one warehouse never twice. Keep it within 32 characters.
- **One-off names.** `mutex_release(options, true)` deletes the row instead of unlocking it, so per-entity locks do not pile up in the table.
- **Show who runs a job.** `mutex_get(name)` returns the `MutexLock` with `Holder`, `Locked`, `LockedUntil` and `Updated_at`, for an admin page or a health check.

## Pitfalls

- **Callers inside one process share the default holder.** Two calls in the same process both get `Locked: true`. Wrap the job in `criticalSection()` as well, or pass a distinct `Holder`; see [Serialize work inside one process](02-serialize-work-in-one-process.md#variations).
- **No `ttl` and no config means no expiry.** A process that dies while holding the lock leaves it locked until someone releases or deletes the row; see [Release stale locks](../../orm-threading/03-mutex-table-and-migration.md#release-stale-locks).
- **Ignoring `renew()` results.** A job that keeps running after `renew()` returned `false` may overlap the instance that took the lock over. Check the signal between steps.
- **`mutex_acquire()` never waits.** It returns `Locked: false` at once; do not treat that as an error.
- **No backend registered.** The helpers then throw `TypeError: DI.resolve(...).acquire is not a function`. Register `OrmMutex` before the first call.
- **Same holder on every replica.** Setting `threading.mutex.holder` to one value on all instances makes them share it, so they stop excluding each other. Leave it empty in a cluster.

## See also

- [Named mutex](../01-named-mutex.md)
- [Mutex backends](../02-mutex-backends.md)
- [Database mutex](../../orm-threading/01-database-mutex.md)
- [Test code that takes a lock](04-test-code-that-takes-a-lock.md)
