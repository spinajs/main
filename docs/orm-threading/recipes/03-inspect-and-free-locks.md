# Inspect and free locks in the database

Every `OrmMutex` lock is a row of the `__mutex__` table, and the package exports the model for it. Query it like any other model to build an admin view of who holds what and when it expires, free a lock that a crashed process left behind, and delete the rows of locks nobody takes any more.

## When to use

- A job reports "already running" and you need to see which instance holds its lock, and since when.
- A process died while holding a lock taken without `ttl`, and the lock never expires on its own.
- Per-record locks released without `deleteOnClose` have left thousands of idle rows.

## What you need

- Packages: `@spinajs/orm-threading`, `@spinajs/orm` and a driver, `luxon`
- The `__mutex__` table created: [Set up database locks for several app instances](01-set-up-database-locks.md)

## Steps

1. List the locked rows, and judge expiry against the database clock (`dbNowMs()`), the same clock `OrmMutex` uses.
2. To free one lock, update its row by name. This ignores the holder: it is an operator action, not a release.
3. To clean up, delete rows that are unlocked and were not touched for a while.

```ts sample
import { DateTime } from 'luxon';
import { modelDriver } from '@spinajs/orm';
import { __mutex__, dbNowMs } from '@spinajs/orm-threading';

export interface LockInfo {
  name: string;
  holder: string;
  takenAt: string | null;
  state: 'held' | 'expired' | 'held, never expires';
  expiresInMs: number | null;
}

export async function listLocks(): Promise<LockInfo[]> {
  const now = await dbNowMs(modelDriver(__mutex__));
  const rows = await __mutex__.where({ Locked: true });

  return rows.map((row) => {
    const until = row.LockedUntil ?? null;
    // PostgreSQL returns BIGINT as a string
    const untilMs = until === null ? null : Number(until);

    return {
      name: row.Name,
      holder: row.Holder,
      takenAt: row.Updated_at.toISO(),
      state: untilMs === null ? 'held, never expires' : untilMs < now ? 'expired' : 'held',
      expiresInMs: untilMs === null ? null : untilMs - now,
    };
  });
}

export async function forceRelease(name: string): Promise<boolean> {
  const result = await __mutex__
    .update({ Locked: false, LockedUntil: null, Updated_at: DateTime.now() })
    .where({ Name: name, Locked: true });

  return result.RowsAffected === 1;
}

export async function purgeIdleLocks(idleDays = 30): Promise<number> {
  const cutoff = DateTime.now().minus({ days: idleDays });

  const result = await __mutex__.destroy().where({ Locked: false }).where('Updated_at', '<', cutoff);

  return result.RowsAffected;
}
```

## How it works

1. `__mutex__` is a regular model on the `default` connection with `Name` as its primary key, so `where()`, `update()` and `destroy()` build ordinary queries on the table.
2. `OrmMutex` stamps `Updated_at` when it takes or releases a lock, so for a locked row it is the time the current holder took it. `renew()` moves only `LockedUntil`.
3. A row with `Locked = true` and a `LockedUntil` in the past is already free: the next `acquire()` on any instance takes it over. `listLocks()` shows it as `expired` instead of leaving you to compare timestamps from different clocks.
4. `forceRelease()` leaves `Holder` as it was. If the old holder is still alive, its next `renew()` returns `false`, because that only matches a locked row, and its `release()` changes a row that is already unlocked.
5. `purgeIdleLocks()` deletes only `Locked = false` rows. The condition is checked in the same `DELETE`, so a lock taken a moment earlier is not removed; a lock whose row was just deleted is created again by the next `acquire()`.

Details: [Mutex table and migration](../03-mutex-table-and-migration.md), [Database mutex](../01-database-mutex.md#important-behaviour).

## Variations

- **Free locks by age.** Locks taken with `ttl: 0` never expire. Unlock rows held longer than an hour with `.whereNull('LockedUntil').where('Updated_at', '<', cutoff)`; see [Release stale locks](../03-mutex-table-and-migration.md#release-stale-locks).
- **Locks of one holder.** `__mutex__.where({ Holder: holder, Locked: true })` lists what one process holds, for example the holder a health check reported.
- **Run the cleanup on a timer.** Call `purgeIdleLocks()` from a scheduled task: [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md).

## Pitfalls

- **Freeing a lock that is still in use.** If the holder is alive and does not check `renew()`, it keeps working while someone else takes the lock. Check the holder first, and prefer a `ttl` with a heartbeat, so a dead holder's lock expires without an operator.
- **Taking or releasing locks through the model.** Writes here skip the owner check `OrmMutex` applies. Use the model to read and to repair; take and release through `Mutex`.
- **Comparing `LockedUntil` with `Date.now()`.** `LockedUntil` is on the database clock. Read "now" with `dbNowMs()`, or the result is off by the skew between the servers.
- **A subclass of the model.** `OrmMutex` uses `__mutex__` itself; a subclass with extra columns is not what it reads or writes. Change the table with a migration instead.

## See also

- [Mutex table and migration](../03-mutex-table-and-migration.md)
- [Lock one record across all instances](02-lock-one-record-across-instances.md)
- [Model API](../../orm/03-model-api.md)
- [Run a job on one instance only](../../threading/recipes/01-run-a-job-on-one-instance.md)
