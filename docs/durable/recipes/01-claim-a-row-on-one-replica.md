# Process each row on one replica with a fenced lease

Several replicas poll one table of pending work, and each row must be handled by one of them at a time. `RowLease` claims a row with one conditional `UPDATE`, and its epoch makes every later write of a replica that lost the row affect 0 rows instead of overwriting the new owner's work.

## When to use

- You keep your own work table (exports, imports, webhooks to deliver) and run the app on more than one replica.
- A replica can die in the middle of a row, and another one must take the row over after a timeout.
- You need writes that commit only while this replica still owns the row.

Need a recurring job or a workflow, not a table of your own? The scheduler and `@spinajs/workflow` already claim their rows this way: see [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md) and [Workflows](../../workflow/README.md).

## What you need

- Packages: `@spinajs/durable`, `@spinajs/orm` and a driver
- An ORM connection named `default` (`db.DefaultConnection`): `DbClock` reads the database time from it
- Three lease columns on the table: an owner, an expiry and an epoch. The epoch must be `NOT NULL` with a default of `0`

## Steps

1. Add the lease columns to the work table. Times are epoch milliseconds in a `BIGINT`, as the scheduler and workflow tables keep them. The `Attempt`, `Progress` and `CancelRequested` columns are used by the next recipes.

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('default')
export class CreateExportJobs_2026_12_13_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('export_jobs', (t) => {
      t.string('Id', 36).primaryKey().notNull();
      t.string('Status', 16).notNull();
      t.longtext('Payload');
      t.bigint('DueAt').notNull();
      t.int('Attempt').notNull().default().value(0);
      t.int('Progress').notNull().default().value(0);
      t.boolean('CancelRequested').notNull().default().value(0);
      t.text('LastError');
      t.string('ClaimedBy', 64);
      t.bigint('ClaimedUntil');
      t.int('ClaimEpoch').notNull().default().value(0);
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('export_jobs').ifExists();
  }
}
```

2. Scan for free rows and claim one. The scan already read each row's epoch, so `claimObserved()` skips the extra read that `claim()` does. `extraWhere` re-checks the status inside the same `UPDATE`, so a row another replica finished between the scan and the claim is not taken.
3. Write the result with `fenced()` in the `WHERE`, check the affected-row count, then `release()` the row.

```ts sample
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { DbClock, RowLease } from '@spinajs/durable';
import { Orm, type IUpdateResult, type IWhereBuilder, type OrmDriver } from '@spinajs/orm';

export const REPLICA_ID = `exporter-${randomUUID()}`;
export const LEASE_MS = 60_000;

export interface ClaimedJob {
  id: string;
  epoch: number;
  claimedAt: number;
}

async function connection(): Promise<OrmDriver> {
  return (await DI.resolve(Orm)).Connections.get('default')!;
}

export async function claimNextExport(): Promise<ClaimedJob | null> {
  const driver = await connection();
  const lease = new RowLease(driver);
  const now = await DI.resolve(DbClock).sync();

  const free = (await driver
    .select()
    .from('export_jobs')
    .columns(['Id', 'ClaimEpoch'])
    .where('Status', 'pending')
    .where('DueAt', '<=', now)
    .where(function (this: IWhereBuilder<unknown>) {
      this.whereNull('ClaimedBy').orWhere('ClaimedUntil', '<', now);
    })
    .take(20)) as Array<{ Id: string; ClaimEpoch: number }>;

  for (const row of free) {
    const target = { table: 'export_jobs', key: { Id: row.Id } };
    const claim = await lease.claimObserved(target, REPLICA_ID, LEASE_MS, now, Number(row.ClaimEpoch), { Status: 'pending' });
    if (claim) return { id: row.Id, epoch: claim.epoch, claimedAt: now };
  }
  return null;
}

export async function completeExport(job: ClaimedJob): Promise<boolean> {
  const driver = await connection();
  const lease = new RowLease(driver);
  const target = { table: 'export_jobs', key: { Id: job.id } };

  const written = (await driver.update().in('export_jobs').update({ Status: 'done' }).where(lease.fenced(target, REPLICA_ID, job.epoch))) as IUpdateResult;
  if (written.RowsAffected !== 1) {
    // Another replica claimed the row after our lease ran out: its run owns the outcome.
    return false;
  }
  return lease.release(target, REPLICA_ID, job.epoch);
}
```

4. Call `claimNextExport()` from a loop or a timer on every replica, and do the work between the claim and `completeExport()`. Work that can outlive the lease needs a heartbeat: see [Keep a lease alive while long work runs](02-keep-a-lease-alive.md).

## How it works

```mermaid
sequenceDiagram
    participant A as Replica A
    participant DB as export_jobs
    participant B as Replica B
    A->>DB: UPDATE ... SET ClaimedBy=A, ClaimEpoch=4 WHERE ClaimEpoch=3 AND free
    DB-->>A: 1 row (A owns epoch 4)
    B->>DB: same UPDATE with ClaimEpoch=3
    DB-->>B: 0 rows (lost)
    Note over A: A stalls past ClaimedUntil
    B->>DB: claim again, epoch 4 to 5
    DB-->>B: 1 row (B owns epoch 5)
    A->>DB: UPDATE SET Status=done WHERE ClaimedBy=A AND ClaimEpoch=4
    DB-->>A: 0 rows, A drops its result
```

1. A row is free when `ClaimedBy` is `NULL` or `ClaimedUntil` is in the past. `claimObserved()` sets the owner, `now + ttlMs` and `observed + 1` in one `UPDATE` conditioned on the observed epoch and on the row being free, and returns `{ epoch }` only when it changed exactly one row.
2. `fenced(target, owner, epoch)` returns the key plus `ClaimedBy = owner` and `ClaimEpoch = epoch`. A replica that stalled past its expiry and lost the row to a new claim still holds the old epoch, so its fenced writes match nothing.
3. `release()` clears the owner and the expiry and keeps the epoch, so the next claim moves past it.
4. `now` comes from `DbClock`: every replica compares expiries against the same database time, not against its own clock. `sync()` reads the database time once and keeps the offset; `now()` adds that offset to local time without a query.

See [`RowLease`](../README.md#rowlease) and [What it provides](../README.md#what-it-provides).

## Variations

- **Claim one known row.** `lease.claim(target, owner, ttlMs, now, extraWhere)` reads the epoch itself; use it when you already know which row you want, for example from a request.
- **Finish and release in one statement.** `update({ Status: 'done', ClaimedBy: null, ClaimedUntil: null }).where(lease.fenced(...))` writes the result and frees the row atomically; `release()` is the same `UPDATE` without the status.
- **Other column names.** `new RowLease(driver, { owner: 'LockedBy', until: 'LockedUntil', epoch: 'LockVersion' })` works on a table whose columns are already named.
- **A connection other than `default`.** `RowLease` takes any `OrmDriver`. `DbClock` still reads time from `default`; register your own `DbTimeSource` to read it elsewhere (see [Test lease and retry timing with a fake clock](05-test-with-a-fake-clock.md) for how a time source is swapped).

## Pitfalls

- **Never pass `Date.now()` as `now`.** Replica clocks drift; a replica whose clock runs ahead takes rows that are still held. Use `DbClock.sync()` or `DbClock.now()`.
- **Check the affected-row count of every fenced write.** A fenced write that matched 0 rows does not throw: your code must notice it and stop.
- **MySQL must report found rows** (mysql2's default). With changed-rows counting, a renewal that writes identical values reads as a lost lease.
- **A claimed row that is never released** stays held until `ClaimedUntil`; another replica takes it over only then. Release in a `finally` when the work ends early.

## See also

- [`RowLease`](../README.md#rowlease)
- [Keep a lease alive while long work runs](02-keep-a-lease-alive.md)
- [Retry a failed row later with backoff](03-retry-with-backoff.md)
- [Query builder](../../orm/05-query-builder.md)
