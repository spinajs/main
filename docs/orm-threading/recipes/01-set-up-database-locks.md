# Set up database locks for several app instances

The `mutex_*` helpers from `@spinajs/threading` need a backend, and nothing registers one for you. `OrmMutex` keeps the locks in a `__mutex__` table on your app database, so every instance that reaches that database shares them, with no Redis and no extra service. This recipe registers it, creates the table, sets the defaults, and adds a startup check that shows which holder this process uses and how far its clock is from the database clock.

## When to use

- Your app runs on several servers or pods that share one database, and you want named locks across them.
- You already call `mutex_acquire()` and it fails with `TypeError: DI.resolve(...).acquire is not a function`.
- You want lock expiry that does not depend on each server's clock.

## What you need

- Packages: `@spinajs/orm-threading`, `@spinajs/threading`, `@spinajs/orm` and a driver. The expiry uses the clock of the database (`driver.clock().epochMillis()`). A driver that does not implement it throws `NotSupported`.
- A connection every instance reaches, set as `db.DefaultConnection`. See [Connections](../../orm/01-connections.md).
- `Configuration` and `Orm` resolved before the first lock. In a SpinaJS app the bootstrap does this.

## Steps

1. Install the package.

   ```sh
   npm install @spinajs/orm-threading
   ```

2. Register `OrmMutex` as the `Mutex` backend in your bootstrap module, before anything takes a lock. Importing the package also registers the `__mutex__` model and its two migrations on the `default` connection.

3. Create the table. Run the migrations as a release step, before the new version starts; by default `Orm` refuses to resolve while one is pending (`db.MigrationCheck`).

   ```sh
   npx spinajs migrate-up
   ```

4. Set the defaults. `ttl` applies to every lock that does not pass its own; `0`, the default, means a lock never expires. Leave `holder` empty, so each process is its own holder.

   ```ts
   this.Config = _.merge(this.Config, {
     threading: {
       mutex: {
         ttl: 5 * 60 * 1000,
         checkInterval: 250,
       },
     },
   });
   ```

5. Check the backend once at startup. The probe takes a throw-away lock, reads the holder this process got, deletes the row, and compares the app clock with the database clock.

```ts sample
import { randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { modelDriver } from '@spinajs/orm';
import { Mutex, mutex_acquire, mutex_release } from '@spinajs/threading';
import { OrmMutex, __mutex__, dbNowMs } from '@spinajs/orm-threading';

DI.register(OrmMutex).as(Mutex);

export interface LockBackendStatus {
  holder: string;
  clockSkewMs: number;
}

export async function checkLockBackend(): Promise<LockBackendStatus> {
  // 6 + 26 characters: Name is a VARCHAR(32) column
  const probe = { Name: `probe-${randomUUID().slice(0, 26)}`, ttl: 5_000 };

  const lock = await mutex_acquire(probe);
  if (!lock.Locked) {
    throw new Error(`lock backend refused the probe lock ${probe.Name}`);
  }
  await mutex_release(probe, true);

  const dbNow = await dbNowMs(modelDriver(__mutex__));

  return {
    holder: lock.Mutex.Holder,
    clockSkewMs: Date.now() - dbNow,
  };
}

export async function logLockBackend(): Promise<void> {
  const status = await checkLockBackend();
  console.log(`locks held as ${status.holder}, app clock ${status.clockSkewMs} ms off the database`);
  // locks held as web-7f9c:4121:a1b2c3, app clock 12 ms off the database
}
```

From here, take locks with the helpers. [Run a job on one instance only](../../threading/recipes/01-run-a-job-on-one-instance.md) shows the full pattern with a lease and a heartbeat; [Lock one record across all instances](02-lock-one-record-across-instances.md) locks per record.

## How it works

1. Every `mutex_*` helper calls `DI.resolve(Mutex)`. The registration makes that return one `OrmMutex` singleton.
2. `acquire()` reads "now" from the database, then runs one conditional `UPDATE` on the `__mutex__` row: it takes the row only when it is unlocked, already held by the same holder, or past its `LockedUntil`. A missing row is inserted first. Of several instances racing for one name, exactly one changes the row.
3. Without `Holder` in the options, the holder is `threading.mutex.holder`, or `processIdentity()` (`<host>:<pid>:<random>`) when that is empty. Each process is a different holder, so replicas exclude each other.
4. `LockedUntil` is stored as epoch milliseconds read from the database clock with `dbNowMs()`. Servers whose clocks drift still agree on when a lock expired; the skew the probe reports does not shorten or lengthen any lease.
5. `release(options, true)` deletes the row instead of unlocking it, so the probe leaves nothing behind.

Details: [Database mutex](../01-database-mutex.md), [Mutex table and migration](../03-mutex-table-and-migration.md).

## Variations

- **Name the holder after the pod.** Override the protected `holderOf()` in a subclass of `OrmMutex` and register that class instead, so the `Holder` column shows which pod holds a lock. See [Name the default holder after the pod](../02-custom-mutex-backends.md#ormmutex-name-the-default-holder-after-the-pod).
- **Longer names.** `Name` and `Holder` are `VARCHAR(32)`. A migration of your own, dated after `MutexHolder_2026_11_16_00_00_00`, widens them: [Widen the name and holder columns](../03-mutex-table-and-migration.md#migration-widen-the-name-and-holder-columns).
- **Inject instead of the helpers.** `@Autoinject(Mutex)` in a service gives the same singleton; see [Inject the mutex into a service](../01-database-mutex.md#inject-the-mutex-into-a-service).
- **No database in unit tests.** Register an in-memory `Mutex` instead: [Test code that takes a lock](../../threading/recipes/04-test-code-that-takes-a-lock.md).

## Pitfalls

- **Registering too late.** A `mutex_*` call made before `DI.register(OrmMutex).as(Mutex)` fails at call time, not at startup. Register in the bootstrap module.
- **One `holder` value on every replica.** Setting `threading.mutex.holder` to the same string everywhere makes all replicas one holder, and all of them get the lock.
- **The table is always on `default`.** The model is bound to the connection stored as `default`; every instance that should share locks must use the same database for it.
- **Upgrading from `Tenant`.** `MutexHolder_2026_11_16_00_00_00` renames the `Tenant` column to `Holder`. Old and new versions cannot run side by side across that migration: stop the old replicas, migrate, start the new ones.
- **Recurring jobs.** For work on a timer, `@spinajs/scheduler` already runs each occurrence once across replicas and records the run; see [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md). Use `OrmMutex` for work that starts elsewhere: a request, a CLI command, a queue message.

## See also

- [Database mutex](../01-database-mutex.md)
- [Mutex table and migration](../03-mutex-table-and-migration.md)
- [Migrations: deploying migrations](../../orm/31-running-migrations.md#deploying-migrations)
- [Run a job on one instance only](../../threading/recipes/01-run-a-job-on-one-instance.md)
