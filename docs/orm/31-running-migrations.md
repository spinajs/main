# Running migrations

Migrations and their seeds run in a deploy step, `npx spinajs migrate-up`, before the application starts. The application itself never migrates: its boot checks that no migration is pending or failed. This page shows both, and how to roll back, lock and repair a run.

`OrmMigrator` applies the pending migrations in timestamp order across every connection, re-reads the table info of the models they touched, runs their `data()` seeds, records each run in a tracking table, and guards runs with a cross-process lock. The command is in [`@spinajs/orm-cli`](../orm-cli/01-applying-migrations.md).

`Orm.resolve()` discovers the migrations and checks, through `OrmMigrationGuard`, that none is pending or failed on any connection; while one is, it fails with `PendingMigrationsException` and applies nothing.

## Deploying migrations

Migrations and their seeds run in a process of their own, `npx spinajs migrate-up`, before the application starts:

1. `npx spinajs migrate-up` (with `--env <env>` when the application runs with one) boots through `resolveMigrationTool()`: it resolves `OrmMigrationGuard` with `[{ Enabled: false }]`, then the `Orm`, which picks up that disabled guard, checks nothing and skips its `db.StrictTableCheck` check, then `OrmMigrator` over that `Orm`.
2. `OrmMigrator.migrate()` takes the run lock of every connection (see [Locking](#locking)), applies the pending migrations in `(timestamp, name)` order across connections, re-reads the table info of the models they touched and runs the `data()` seeds of the migrations it applied. See [A run](#a-run-migrationrunnerup).
3. After a full run the command checks the model tables as the application's boot will, and exits `1` when a registered model still has no table. See [Applying migrations](../orm-cli/01-applying-migrations.md).

Run it as a release step, a Kubernetes `Job` or init container, or a `predeploy` script. Replicas that run it at the same time are safe: each run holds one lock per connection for the whole run, seeds included, so the second one waits for the first and then finds nothing pending.

Seeds also run on demand, with `npx spinajs migrate-seed` ([Seeding](../orm-cli/09-seeding.md)). A desktop or Electron main process that has no deploy step migrates itself, explicitly, before anything else resolves the `Orm`:

```ts sample
import { resolveMigrationTool } from '@spinajs/orm';

export async function migrateOnLaunch(): Promise<void> {
  const migrator = await resolveMigrationTool();
  await migrator.migrate();

  // the tool's Orm skipped its table check; make it now that the tables exist
  if (migrator.Orm.StrictTableCheck) {
    await migrator.Orm.reloadTableInfo({ strict: true });
  }
}
```

The `Orm` that call cached is the one the rest of the process gets from `DI.resolve(Orm)`: it was booted without the check, so the strict table check runs explicitly after `migrate()`. An app that boots first and migrates only when the boot fails works the same way: the failed boot caches nothing, so `resolveMigrationTool()` runs right after it. Over an `Orm` that did boot, the tool refuses; such an app (booted with `'warn'`) migrates with `new OrmMigrator(orm).migrate()`.

```ts sample
import { DI } from '@spinajs/di';
import { Orm, PendingMigrationsException, resolveMigrationTool } from '@spinajs/orm';

export async function bootOrMigrate(): Promise<Orm> {
  try {
    return await DI.resolve(Orm);
  } catch (err) {
    if (!(err instanceof PendingMigrationsException)) {
      throw err;
    }

    const migrator = await resolveMigrationTool();
    await migrator.migrate();
    await migrator.Orm.reloadTableInfo({ strict: true });
    return migrator.Orm;
  }
}
```

## Boot check, `DI.resolve(Orm)`

1. Once the migrations, models and converters are registered, `Orm.resolve()` resolves `OrmMigrationGuard` from its container and keeps it as the protected `MigrationGuard`. A guard already cached in that container, such as the disabled one `resolveMigrationTool()` resolved, is reused. `OrmMigrationGuard` is `@PerChildInstance()`: one per container, so a migration tool resolved in a `DI.child()` gets its own guard, not the enabled one an application left in the parent.
2. When the guard is disabled (`Enabled` is `false`), steps 3 to 6 are skipped.
3. `OrmMigrationGuard.check(orm)` first refuses a configuration that still sets `db.Connections[].Migration.OnStartup`, with any value and whatever the check mode, with one `OrmException` naming every such key: `Migration.OnStartup is no longer supported (set in db.Connections[main].Migration.OnStartup): the application never migrates. Remove the key and run "npx spinajs migrate-up" as a deploy step.` Alias and `default` entries are not named twice.
4. It reads each connection's check mode, `Migration.Check`, else `db.MigrationCheck`, else `'fail'`. A connection set to `'off'` is not read at all. For the others it calls `MigrationRunner.status({ readOnly: true })`, so each connection's own `Migration.Service` answers, and no tracking table or lock table is created or upgraded.
5. Pending and failed migrations on `'warn'` connections are logged, one warning per connection through the `ORM` logger, and the boot goes on. Those on `'fail'` connections are thrown together in one `PendingMigrationsException` (`pending`, `failed`), sorted by connection, then in run order. Its message names the pending migrations per connection, then each failed one:

   ```text
   Database is not migrated: 2 pending migration(s) on connection main (CreateInvoices_2026_10_06_09_00_00, AddInvoiceDueDays_2026_10_07_09_00_00). The application never migrates on its own: run "npx spinajs migrate-up" (add --env <env> when the application runs with one), then start it again.
   Migration AddInvoiceIndex_2026_10_08_09_00_00 on connection main FAILED in an earlier run and blocks migrate-up: inspect it with "npx spinajs migrate-status", then record what happened with "npx spinajs migrate-resolve --name AddInvoiceIndex_2026_10_08_09_00_00 --applied" (or --rolled-back).
   ```

   (one line in the real message; split here for reading).
6. A throw in step 3 or 5 makes `Orm.resolve()` close its connections and reject with that error. The `Orm` is not cached.
7. `Orm.resolve()` reads the table info of every registered model once. With `db.StrictTableCheck` on (the default) and the guard enabled, one `OrmException` names every registered model, on any connection, whose table is missing, for example `Missing tables (db.StrictTableCheck): model PolicyRecord: table authz_policy on connection authz (main). Create them (run their migrations) or set db.StrictTableCheck to false`. The `Orm` closes its connections and is not cached. A disabled guard skips this check and logs one warning that lists every missing table instead.
8. It wires relations and installs the model statics. The `Orm` is cached. No migration and no `data()` runs.

```mermaid
sequenceDiagram
  participant Op as Deploy step
  participant Tool as resolveMigrationTool()
  participant Mg as OrmMigrator
  participant DB as Database
  participant App as Application
  participant Orm
  participant G as OrmMigrationGuard
  Op->>Tool: npx spinajs migrate-up
  Tool->>G: resolve [{ Enabled: false }]
  Tool->>Orm: resolve: no check, no strict table check
  Tool->>Mg: resolve [orm]
  Op->>Mg: migrate()
  Mg->>DB: run lock, up(), re-read touched models, data(), release
  Op-->>Op: exit 0, or 1 when a model has no table
  App->>Orm: DI.resolve(Orm)
  Orm->>G: resolve (enabled)
  Orm->>G: check(orm)
  G->>DB: status({ readOnly: true }) per checked connection
  alt a 'fail' connection has a pending or FAILED migration
    G-->>Orm: PendingMigrationsException
    Orm-->>App: rejected, connections closed
  else nothing to report, or only 'warn' connections
    Orm->>DB: read table info, db.StrictTableCheck
    Orm-->>App: resolved Orm
  end
```

The CLI commands of other packages that open the database (`@spinajs/authn-keys`, `authn-local`, `authn-orm`, `authn-token`, `authn-totp`, `authz-orm`, `authz-rbac`, `scheduler`, `upload` and `users`) boot the `Orm` as an application does, so they refuse to run on a database with pending migrations: run `migrate-up` first.

## How a run works

### Touched models

`MigrationRunner.up()` records, while a run executes, the tables every schema statement names:

| Statement | Recorded |
| --- | --- |
| `schema().createTable()`, `alterTable()` (including `rename()`), `dropTable()`, `cloneTable()`, `createView()`, `dropView()`, `index()` | the table or view names |
| `createEvent()`, `dropEvent()`, `createDatabase()`, `tableExists()`, any DML | nothing |
| `schema().raw()`, `dropDatabase()`, an `index()` drop without `table()`, another builder in schema context | every table of the connection |
| SQL sent straight to any connection's driver (`executeOnDb()`) inside `up()` | every table of that connection |
| any migration applied by a custom `OrmMigrationService` | every table of the connection |

`touched.models` are the registered models whose `TableName` (case-insensitive) and connection match. Connections are matched by the driver's `Name`, so a statement through an alias, or through another driver instance of the same connection, counts for it. `wireRelations()` reads no column info, so relations are not wired again. A faked run (`fake: true`) touches nothing.

### A run, `MigrationRunner.up()`

1. `MigrationRunner.plan()` validates and orders the registry:
   - With a `name`, it keeps that migration only and throws `OrmException` when nothing is registered under it.
   - It parses each name's timestamp and throws `OrmException` for an invalid one, refusing the whole set.
   - It sorts by `(timestamp, name)`.
   - It reads each class's connection with `extractMigrationDescriptor()`. A migration without `@Migration()` or naming a connection that is not configured is skipped with a warning.
   - With a `connection` option, it resolves the name to a driver (aliases included) and throws `OrmException` when no connection answers to it.
   - It groups units by driver, so two names aliased to one connection run once.
2. The runner takes the run lock of every connection in the plan, in connection-name order, and holds it until the call ends (see [Locking](#locking)).
3. `MigrationRunner.stretches()` asks each connection's service for `status()`, keeps pending and failed units, sorts them globally by `(timestamp, name)`, and cuts them into runs of consecutive same-connection migrations. A connection with nothing pending still gets an empty run at the end, so its failed-row guard still applies.
4. For each run, `MigrationRunner` resolves the connection's `OrmMigrationService` (the `Migration.Service` token, or `DefaultMigrationService`), checks the run lock and calls `service.up(units, { fake, continueBatch, lock })`. Returning to a connection continues the batch it opened earlier in the same call.
5. `DefaultMigrationService.up()`:
   1. `ensureStorage()` creates or upgrades the tracking table and the lock table.
   2. With `lock`, it takes no lock of its own; otherwise `withLock()` takes the connection's lock for this call.
   3. It reads the tracking rows and throws `OrmException` when any row is in the failed state.
   4. It filters out applied units and warns about [interrupted](#migration-states) ones it is about to re-run.
   5. It resolves every pending migration from the connection's container with the driver as constructor argument.
   6. It picks the batch: one past the highest applied batch, or the same batch with `continueBatch`.
   7. With `fake`, it records every pending migration as applied without calling `up()` and returns.
   8. Otherwise, per migration and inside the [transaction mode](10-migrations.md#transaction-modes): it checks the lock (`lock.assertHeld()`), opens the row (`StartedAt`), warns on a checksum mismatch, calls `migration.up(driver)`, then closes the row with `FinishedAt`, `Batch` and `Checksum`.
6. On failure, the service waits for the transaction to unwind, writes the error message and stack into the row's `Logs`, and throws `OrmException('Migration <name> failed on connection <connection>: ...')` with the original error as `inner`. Later migrations do not run. A lost lock throws `MigrationLockLostException` before the next migration starts and writes no `Logs`. The lock is released in either case.
7. Still under the run lock, when `touched.models` is not empty, the runner calls the host's `reloadTableInfo({ models: touched.models })` (the `Orm` it was built over; a host without the method reads nothing).
8. `up()` resolves with `IMigrationUpResult`: `executed`, the `OrmMigration` instances it applied, and `touched.models` (see [Touched models](#touched-models)).

```mermaid
sequenceDiagram
  participant C as Caller (OrmMigrator, CLI)
  participant R as MigrationRunner
  participant S as DefaultMigrationService
  participant L as spinajs_migration_lock
  participant T as spinajs_migration
  participant M as OrmMigration
  C->>R: up(name?, options?)
  R->>R: plan()
  R->>S: acquireRunLock()
  S->>T: ensureStorage()
  S->>L: INSERT Id=1 (wait, steal if stale), refresh every StaleAfter / 3
  R->>R: stretches()
  R->>S: up(units, { fake, continueBatch, lock })
  S->>T: read rows, refuse if a row failed
  loop each pending migration
    S->>S: lock.assertHeld()
    S->>T: open row (StartedAt)
    S->>M: up(driver)
    S->>T: close row (FinishedAt, Batch, Checksum)
  end
  S-->>R: applied migrations
  R->>L: DELETE Id=1 (lock.release())
  R-->>C: { executed, touched }
```

### Rollback, `MigrationRunner.down()`

1. `plan()` runs as for `up()`. There is no global reordering: each connection rolls back in turn.
2. The runner holds the run lock of each connection in the plan; `DefaultMigrationService.down()` ensures storage and checks the lock before each migration.
3. Failed rows do not block a rollback. The service warns that they stay blocking afterwards.
4. It targets the last batch, every applied migration with `all: true`, or, with a `name`, only that migration, whatever batch it is in (the runner passes `named: true` to the service).
5. Without a `name`, targeted rows without a registered class are warned about as orphans and stay applied.
6. It runs `down(driver)` newest first, by `(timestamp, name)` descending, inside the transaction mode, and deletes each row after its `down()` succeeds. With `fake`, it deletes the rows without calling `down()`.
7. A failing `down()` throws `OrmException('Migration <name> failed to roll back on connection <connection>: ...')`. No `Logs` row is written, so `down()` stays available as a recovery path.

### Status and resolve

- `MigrationRunner.status(options?)` returns one `IMigrationStatusEntry` per registered migration whose connection is configured. It never takes the lock. `connection` limits the report to one connection and throws for a name nothing answers to. `readOnly: true` issues no DDL: it creates and upgrades no tracking table, reports every unit pending when the table is absent, and reads a legacy row without `FinishedAt` as applied, as the upgrade backfill would. `OrmMigrationService.status(units, { readOnly })` is the per-connection equivalent. The boot check, `migrate-status`, `migrate-up --dry-run` and `migrate-seed` read with `readOnly: true`. A custom service that ignores the option may create or upgrade its own storage when the application boots.
- `MigrationRunner.resolve(name, action)` forces the recorded state of a failed or interrupted migration without running it. It holds the connection's run lock, so it waits for a run in progress. A run that died does not keep the lock: a session lock ends with its session, and a lock-table row nobody refreshes goes stale after `Lock.StaleAfter`.

## `OrmMigrator`

| Member | Meaning |
| --- | --- |
| `constructor(Orm: Orm)` | Builds `Runner` over `Orm`. `resolveMigrationTool()` resolves it as `container.resolve(OrmMigrator, [orm])`. |
| `Orm` | Read-only: the `Orm` the migrator runs over. |
| `Runner` | The `MigrationRunner` over the `Orm`'s migrations and connections. |
| `migrate(options?: IOrmMigrateOptions)` | `IMigrationUpOptions` plus `name` and `skipSeed`. Under one run lock per connection: applies, re-reads the touched models, runs `data()` (not with `fake` or `skipSeed`). Resolves with the applied migrations. With `name`, it locks only that migration's connection, with `placement` that placement and not its base connection, and an unknown name throws before any lock is taken or storage created. Once the run locks are released it emits `orm.migrated` on the `Orm`'s container with `(container, orm, applied)`, so a listener of `di.resolved.Orm` that found no tables can look again. A run that applied nothing and a `fake` run emit too; a run that threw does not. A listener that throws is logged and does not change what `migrate()` resolves with; the container stops at that listener, so the ones registered after it do not receive the event. |
| `seed(options?: IOrmSeedOptions)` | `name`, `connection`. Under the run lock (with `name`, only of the connection it runs on): runs `data()` of every applied migration (or only `name`, or only one connection's) in `(timestamp, name)` order; every hook runs and the failures are reported in one `OrmException`. It reads the tracking table without DDL. When no connection in scope has anything applied, it takes no lock and creates no table; otherwise taking the run locks creates any missing tracking and lock table of each connection it locks, also of one with nothing applied. A `name` that is registered but not applied throws `Migration <name> is not applied on any configured connection - nothing to seed` (`on connection <connection>` with `connection`). Resolves with the seeded migrations. What `migrate-seed` runs. |
| `plan(options?: { name?, connection? })` | `Promise<IMigrationPlanEntry[]>`: what `migrate()` with the same options would apply, in order, as `{ name, connection, batch }`, then the FAILED migrations that stop it, with `failed: true`. Read-only: no tracking table is created, no lock taken, nothing applied. What `migrate-up --dry-run` prints. |

The `Orm` never resolves `OrmMigrator`, and resolving it migrates nothing. It is a DI singleton, so it keeps the `Orm` it was first constructed over.

`resolveMigrationTool(container = DI.RootContainer): Promise<OrmMigrator>` is how a migration tool boots (`@spinajs/orm-cli`, `migrateTestDatabase()`, a desktop main process):

1. It resolves `OrmMigrationGuard` with `[{ Enabled: false }]` in `container`. When the guard cached there is enabled (something resolved the `Orm` or the guard first, so the `Orm` there was or will be booted as an application), it throws `OrmException`: `resolveMigrationTool() needs the boot guard disabled, but the guard in this container is enabled ...`.
2. It resolves the `Orm`, which picks up that disabled guard: no boot check and no `db.StrictTableCheck` check, so it boots on a database with pending or failed migrations and before their tables exist.
3. When that `Orm` comes from a parent container that booted it as an application (an `Orm` cached there, or registered there and built there with the parent's guard), it throws `OrmException` naming the container to use instead.
4. It resolves `OrmMigrator` with `[orm]` and returns it. When the cached `OrmMigrator` runs over another `Orm` (the `Orm` was uncached alone), it throws `OrmException`: `The cached OrmMigrator runs over an Orm that is no longer cached: uncache Orm and OrmMigrator together ( or DI.clearCache() ) before resolving the migration tool again`.

Call it before anything else resolves the `Orm` in `container`, and in the container that registers the `Orm` when the application registers its own subclass. An application boot that failed (a pending migration, or a missing table under `db.StrictTableCheck`) caches neither the `Orm` nor its guard, so the tool can run right after it in the same process. A tool's boot does not read `Migration.OnStartup`, so `migrate-up` runs on a configuration that sets it; the application's boot then names the key.

## `MigrationRunner`

`OrmMigrator.Runner` is the `MigrationRunner` of the resolved `Orm`.

| Method | Options | Result |
| --- | --- | --- |
| `up(name?, options?: IMigrationUpOptions)` | `fake`, `connection`, `placement` | `Promise<IMigrationUpResult>`: `executed` and `touched.models` (`IMigrationTouched`). Re-reads the table info of `touched.models`; runs no `data()`, use `OrmMigrator.migrate()` for that. |
| `down(name?, options?: IMigrationDownFacadeOptions)` | `fake`, `connection`, `placement`, `all` | `Promise<OrmMigration[]>`: the migrations rolled back, empty when `name` is not applied. |
| `status(options?: IMigrationRunnerStatusOptions)` | `readOnly`, `connection`, `placement` | `Promise<IMigrationStatusEntry[]>`, see [Status and resolve](#status-and-resolve) |
| `pending(name?, connection?, placement?)` | as `up()` | `Promise<IMigrationPlanEntry[]>`: what `up()` would apply, in run order; `batch` is one past the connection's highest applied batch. The FAILED migrations of every connection the run would touch follow, with `failed: true`, whatever `name` is: `up()` throws at the first stretch of such a connection, so nothing from there on, on any connection, is listed as applied. `batch` counts registered migrations only, so an applied row whose class is gone, in a higher batch, makes it lower than the one the run records. Read-only. |
| `resolve(name, action: MigrationResolveAction, options?)` | `'applied'` or `'rolled-back'`; `connection`, `placement` | `Promise<void>` |
| `withRunLock(connection, fn, name?, placement?)` | connection name, or `undefined` for all; migration name; placement connection name | Holds the run lock of every connection with registered migrations (or only `connection`, or only the connection `name` runs on, or only the `placement` of `connection`) while `fn` runs, and resolves with its result. The runner calls inside `fn` reuse the locks it holds. An unknown `name` throws before any lock is taken. |
| `assertRunLocksHeld()` | none | Rejects with `MigrationLockLostException` when a lock of the enclosing `withRunLock()` was lost. |

| Option | Meaning |
| --- | --- |
| `fake` | Record the outcome without calling `up()` / `down()`. |
| `connection` | Limit the run to one connection, by name or alias. |
| `placement` | Run the `PerPlacement` migrations of `connection` on this connection instead; needs `connection`. See [Migrations per placement](10-migrations.md#migrations-per-placement). |
| `all` | `down()` only: roll back every batch instead of the last one. A `name` is found in every batch without it. |

`compareMigrationNames(a, b)` compares two migration names the way a run orders them: by timestamp, then by name.

`@spinajs/orm-cli` exposes the same operations as `migrate-up` (`OrmMigrator.migrate()`), `migrate-seed` (`OrmMigrator.seed()`), `migrate-down`, `migrate-status`, `migrate-resolve` and `migrate-create`. It boots through `resolveMigrationTool()`, so booting the CLI applies nothing on its own and is not refused by the boot check: `migrate-status` reports pending work and `migrate-resolve` reaches a FAILED row.

## Migration states

| `IMigrationStatusEntry` field | Row shape | Meaning |
| --- | --- | --- |
| `applied` | `FinishedAt` set, `RolledBackAt` null | Applied; skipped by `up()`. |
| `failed` | `FinishedAt` null, `Logs` set | `up()` threw. Blocks every later `up()` on the connection. |
| `interrupted` | `StartedAt` set; `FinishedAt`, `Logs`, `RolledBackAt` null; no fresh lock | The process died mid-run. Still pending; `up()` re-runs it with a warning. |
| `rolledBack` | `RolledBackAt` set | Resolved as rolled back; pending again. |
| `pending` | no row, or not applied and not failed | Will run on the next `up()`. |
| `checksumMismatch` | stored `Checksum` differs | The class source changed after it was applied. Advisory. |

The entry also carries `name`, `connection`, `batch`, `startedAt` and `finishedAt`.

## Recovering from a failed run

1. Read the row's `Logs` column to see what broke.
2. Fix the database by hand, or roll the partial change back.
3. Call `migrator.Runner.resolve(name, 'applied')` (or `migrate-resolve`) when the change is complete, or `resolve(name, 'rolled-back')` to make the migration pending again.

`resolve()` accepts failed and interrupted rows only; any other row throws `OrmException`. `'applied'` stamps `FinishedAt`, the next batch number and the checksum; `'rolled-back'` stamps `RolledBackAt` and clears `Logs`. A failed row whose class no longer exists cannot be resolved: delete it from the tracking table by hand.

## Locking

One migration run per connection at a time, across processes. `up()`, `down()` and `resolve()` of `MigrationRunner` each hold the run lock of every connection in their plan for the whole call. `OrmMigrator.migrate()` (`migrate-up`) holds it across the migrations and their `data()` seeds, so a second run waits for the seeds too. `status()` never takes it.

1. The runner takes the locks before it reads anything, in connection-name order (code-unit order), so two runs cannot deadlock each other, and releases them in reverse. A failed release is logged, not thrown.
2. Each lock comes from `service.acquireRunLock()`. `DefaultMigrationService` runs `ensureStorage()`, then takes the `MigrationLock` registered in the driver's container. The runner passes the held lock as `lock` to the service, which then takes no lock of its own.
3. The lock is checked before each migration: the runner checks it before each stretch, `DefaultMigrationService` before each migration, and `migrate()` before the seeds. A lost lock throws `MigrationLockLostException`, the run stops, and no failure is recorded, because the next migration never started.
4. A custom `OrmMigrationService` without `acquireRunLock()` gets no run lock and no `lock` option, and keeps locking inside its own calls. One that implements it must take no lock of its own when `lock` is given (it would wait for the runner's until `Lock.Timeout`), and should call `lock.assertHeld()` before each migration.
5. `Lock.Enabled: false` takes no lock at all.

### The lock-table row, `TableMigrationLock`

`OrmDriver.resolve()` registers `TableMigrationLock` as `MigrationLock`, so every driver has it unless the driver registers its own class over the token. `Lock.Mode: 'table'` forces it even then; use it behind PgBouncer in transaction pooling mode, which does not keep a session. `Lock.Mode: 'table'` resolves the `TableMigrationLock` token, so a subclass of it is registered both `.as(MigrationLock)` and `.as(TableMigrationLock)`.

1. It inserts row `Id = 1` into `<Table>_lock`, with `AcquiredAt` and `Owner` (`<hostname>:<pid>:<nonce>`). The unique `Id` lets the database pick the winner.
2. When the insert fails and the holder's `AcquiredAt` is older than `Lock.StaleAfter`, it logs a warning, deletes the row where `Owner` and `AcquiredAt` are still the ones it read and retries at once. Two runs that judge one dead row together cannot both win: the second DELETE matches nothing, and neither does a DELETE of a row its holder refreshed after it was read. One acquisition steals at most `MIGRATION_LOCK_MAX_STEALS` (3) times.
3. Otherwise it polls every `MIGRATION_LOCK_POLL_INTERVAL` (500 ms) until `Lock.Timeout` (a row written under this run's own session lock can run it past that, see below), then throws `OrmException` naming the holder and the time its row goes stale. `migrate-resolve` after a crash waits the same way: wait until then, or delete the row from `<Table>_lock` by hand.
4. While held, it refreshes `AcquiredAt` every `StaleAfter / 3` where `Owner` is its own (a row taken under an advisory lock at most every `MIGRATION_LOCK_ADVISORY_HEARTBEAT`, 5 s), so only the row of a holder that stopped refreshing goes stale. A failed refresh is logged.
5. `assertHeld()` fails once no refresh has gone through for longer than `StaleAfter`, or once a refresh matched no row: another run may have taken the row, or has. A refresh counts by the time its UPDATE returned, so one held back past `StaleAfter` still fails the run. A driver that reports no row count, such as mssql with `NOCOUNT ON`, leaves only the `StaleAfter` rule.
6. `release()` stops the refresh and deletes row `Id = 1` only while `Owner` is its own, so a run that lost the row never deletes the row of the run that took it.

A dialect lock that also takes the row calls `acquireUnderAdvisory(request)` while it holds its advisory lock. The row's `Owner` then ends with `migrationLockAdvisoryMark(request.key)`: `:advisory:` and the first 8 hex chars of the SHA-256 of the key. A row with the same mark found by the next advisory holder is deleted once that holder has seen it go two heartbeats unrefreshed: its writer lost that advisory lock, and either crashed or, when the server ended its session, is still migrating and refreshing the row. The two heartbeats are timed by the waiting process, not by `AcquiredAt`, so clock skew does not shorten them, and such a row's age is not judged at all: neither a `StaleAfter` below the heartbeat nor a clock running ahead takes over a row that is still refreshed. A marked row found unrefreshed at `request.timeout` is watched past it, for at most two heartbeats and a poll interval (10.5 s), so a shorter timeout still takes over a crashed run's row; the wait ends as soon as the row is refreshed. Any other row keeps the `StaleAfter` rule: a row without a mark, a row of an earlier release ending in `:advisory`, and a row marked under another key, which two configs spelling one table differently (`Schema` unset and `'public'`) both reach. `acquire()` keeps the rule for every row. Call `acquireUnderAdvisory()` only while holding the advisory lock exclusively for this acquisition, on a session of its own: advisory locks are re-entrant per session.

`StaleAfter` is the staleness rule of this lock only; the session locks below take their row refresh and keep-alive intervals from it. Staleness is judged by the client clock, so hosts whose clocks disagree steal early or wait long by the skew. `status()` reports a row as interrupted only once no fresh lock row exists, so with `Lock.Enabled: false` it reports every open row as interrupted.

### A driver's own lock

A driver registers its lock in its `resolve()`, after `super.resolve()`, over the `MigrationLock` token:

```ts
this.Container.register(MyMigrationLock).as(MigrationLock);
```

`MigrationLock` is constructed with the driver. `acquire(request)` waits up to `request.timeout` and resolves with an `IMigrationLockHandle` (`holder`, `assertHeld()`, `release()`); `isHeld(request)` answers `status()` and never takes the lock. `request.key` is `migrationLockKey(driver, table)`, `spinajs_migration:<Database>:<Options.Schema>:<Table>`; `advisoryKeyPair(key)` turns it into the two int32 halves of its SHA-256. `assertHeld()` must reject with `MigrationLockLostException` on any failure to verify the lock.

### Session locks: postgres, mysql and mssql

`SessionMigrationLock` is the base for a lock the database keeps for a session. The postgres, mysql and mssql drivers register one each:

| Driver | Lock | Session | Inspect |
|---|---|---|---|
| `orm-driver-postgres` | `PostgresMigrationLock`: `pg_try_advisory_lock(k1, k2)` with `advisoryKeyPair(key)` | a `pg.Client` outside the pool | `pg_locks` where `locktype = 'advisory'` |
| `orm-driver-mysql`, `orm-driver-mysql-ssh` | `MySqlMigrationLock`: `GET_LOCK('spinajs_mig_<sha1 of key>', 0)` | a connection outside the pool (through an SSH tunnel of its own) | `SELECT IS_USED_LOCK(name)` |
| `orm-driver-mssql` | `MsSqlMigrationLock`: `sp_getapplock` with `@LockOwner = 'Session'` | a pool of exactly one connection | `sys.dm_tran_locks` where `resource_type = 'APPLICATION'` |

1. `acquire()` opens the session and polls a non-blocking attempt every `MIGRATION_LOCK_POLL_INTERVAL` until `Lock.Timeout`. Holding the lock takes no pooled connection, so `Pool.Max: 1` still serves the migrations, but the row refresh does: see the `Pool.Max: 1` caveat in [Best practices](#best-practices). The session is named `spinajs-migration-lock:<connection>`, and its idle limit is turned off where the server has one (mysql `wait_timeout`, postgres 14+ `idle_session_timeout`; SQL Server has none).
2. It then takes the lock-table row with `TableMigrationLock.acquireUnderAdvisory()`, with its refresh, inside the same `Lock.Timeout`. A process that takes only the row is kept out too. If the row cannot be taken, the session lock is given back.
3. `assertHeld()` asks the lock's own session whether it still holds the lock. A dead or killed session frees the lock, and the run stops with `MigrationLockLostException` before its next migration. It also checks the row. Between migrations the session is asked the same every `min(StaleAfter / 3, MIGRATION_LOCK_SESSION_KEEPALIVE)` (30 s), so a proxy or gateway does not drop it as idle; a failed answer marks the lock lost for good.
4. `release()` deletes the row, then unlocks and closes the session.
5. `isHeld()` is true when any session holds the lock or a fresh row exists.

A crashed run leaves its row behind, marked with the key's advisory mark, and its session lock is freed. The next run that takes the session lock for the same key deletes that row once it has seen it go two heartbeats (10 s) unrefreshed, so it does not wait for `StaleAfter`. A run whose session the server ended while it still migrates keeps refreshing its row, so the next run waits until that run stops before its next migration and releases the row, or until `Lock.Timeout`, plus the overrun described next. A `Lock.Timeout` shorter than the two heartbeats does not prevent the takeover: a run that finds the row unrefreshed at its timeout goes on watching it, for at most 10.5 s (two heartbeats and a poll interval) past the timeout, and fails at once if the row is refreshed meanwhile. So a run facing a live holder that lost its session but still refreshes its row fails at that holder's next refresh, up to about 5 s past `Lock.Timeout`, and the error names the wait made. The wait is timed with a monotonic clock, so a step of the waiting host's wall clock does not shorten it. Its error says which: the row is still being refreshed (that run may still be migrating), or it was not watched long enough to tell. An unmarked row, from an earlier release or `Lock.Mode: 'table'`, still waits for `StaleAfter`.

A host that disappears without closing its connections (power loss, a network partition) leaves its session open on the server, and the lock with it, until the server's TCP keepalive gives up on the connection, often two hours with operating-system defaults. Until then the next run fails after `Lock.Timeout` naming the lock; end the session by hand (`pg_terminate_backend`, `KILL`) to go on sooner.

Use `Lock.Mode: 'table'` where a session lock does not exclude: postgres behind PgBouncer in transaction pooling (or any pooler that does not pin a session), where the lock and its checks land on different server connections, and mysql multi-primary clusters (Galera / Percona XtraDB Cluster, Group Replication in multi-primary mode), where `GET_LOCK` is local to one node. `release()` after the session died only logs, at debug level, that the unlock failed: the lost lock was already reported by `assertHeld()`.

## Schema

`DefaultMigrationService.ensureStorage()` creates both tables before every `up()`, `down()`, `resolve()`, run lock and `status()` without `readOnly`. A `status({ readOnly: true })`, as the boot check, `migrate-status` and `migrate-up --dry-run` read it, creates and upgrades nothing. It tolerates a peer process creating them at the same moment, and adds missing columns to a tracking table from an older layout, copying `CreatedAt` into the missing `StartedAt` and `FinishedAt` and setting `Batch` to `1`.

### `spinajs_migration`

The name comes from `Migration.Table`. `IMigrationRecord` is the row type.

| Column | Type | Meaning |
| --- | --- | --- |
| `Migration` | `string`, unique, not null | Migration class name. |
| `CreatedAt` | `dateTime`, not null | When the row was first written. |
| `StartedAt` | `dateTime`, not null | When the last attempt started. |
| `FinishedAt` | `dateTime` | When it was applied; null while running, failed or after a rolled-back resolution. |
| `RolledBackAt` | `dateTime` | Set by `resolve(name, 'rolled-back')`. |
| `Logs` | `text` | Error message and stack of a failed `up()`. |
| `Checksum` | `string(64)` | `migrationChecksum()`: SHA-256 of the class source text. |
| `Batch` | `int`, not null, default `1` | Run that applied the migration; `down()` rolls back the highest. |

`down()` deletes the row of a rolled-back migration rather than stamping it.

### `spinajs_migration_lock`

| Column | Type | Meaning |
| --- | --- | --- |
| `Id` | `int`, unique, not null | Always `1`; the unique constraint makes the insert the lock. |
| `AcquiredAt` | `dateTime`, not null | Client time the lock was taken or last refreshed. |
| `Owner` | `string(255)`, not null | `<hostname>:<pid>:<nonce>` of the holder, with `:advisory:<hash8>` of the advisory key appended when the holder also holds the driver's advisory lock. |

## Important behaviour

- `Orm.resolve()` never applies a migration and never runs `data()`. With `'fail'` (the default) it refuses to boot until `migrate-up` ran; with `'warn'` or `'off'` it boots on whatever schema it finds.
- The boot check reads the tracking tables only. An application that changed the database by hand without recording it, or a migration on a connection that is not configured, is not reported.
- `migrate()` and `Runner.up()` re-read only the touched models, once per call: a model of a table `Runner.up()` created can write right after it. `Runner.down()` reads no table info; call `orm.reloadTableInfo()` after it.
- A re-read model holds what its table holds after the run: a column a migration dropped or renamed leaves the model. See [Models](02-models.md#how-it-works).
- A database whose schema exists without tracking rows (tables created by SQL scripts) fails the boot with every migration pending. Check that the schema matches the migrations, then run `npx spinajs migrate-up --fake` once: it records every pending migration as applied without running `up()` or `data()`. Or set `Migration.Check: 'off'` for that connection.
- `up()` applies pending migrations in `(timestamp, name)` order across all connections, not connection by connection.
- A failed row on a connection blocks every later `up()` there, even one with nothing pending, until `resolve()` clears it.
- An interrupted migration re-runs from the top. Under `MigrationTransactionMode.None`, whatever it applied before the crash is still in the database, and non-idempotent data changes apply twice.
- The checksum hashes the transpiled class source, so a compiler upgrade changes it as readily as an edit. A mismatch only logs a warning.
- `down(name)` rolls that migration back even when later migrations were applied on top of it. A custom `OrmMigrationService` gets one unit and `named: true`; one that ignores `named` and looks at the last batch only does not find an older migration.
- `resolve('applied')` through `MigrationRunner` stores the checksum. Calling the service's `resolve()` without the `unit` argument leaves `Checksum` null, so drift is never reported for that row.
- Two connections on one database that share `Migration.Table` share one lock row. A run over both takes the first connection's lock and then waits for itself on the second until `Lock.Timeout`, and fails. Give each connection on a database its own `Migration.Table`.

## Best practices

- Keep `Lock.StaleAfter` well above the longest stretch a run may go without reaching the database, such as a long synchronous step: the lock-table row is refreshed every `StaleAfter / 3`, and a run that cannot refresh it for `StaleAfter` loses it.
- With `Pool.Max: 1` and the lock-table row (sqlite, or `Lock.Mode: 'table'`), the refresh can wait behind an open `PerRun` or `PerMigration` transaction. Keep `Lock.StaleAfter` above the longest such transaction, or the run stops before its next migration.
- With a session lock (postgres, mysql, mssql) the row refresh shares the pool too. With `Pool.Max: 1`, a single statement longer than 10 s, such as a large `CREATE INDEX`, leaves the row unrefreshed for that long. If the lock session also dies during it, the next run takes the row over after 10 s while that statement is still running. The first run stops at its next `assertHeld()`, before its next migration (with `PerRun` its open transaction rolls back), but the long statement has already run alongside the next run. Use `Pool.Max` of 2 or more for long migrations.
- Run `npx spinajs migrate-up` as a deploy step, before the new application version starts, and let the boot check stop a start that skipped it.
- Boot processes that inspect or operate on migrations, such as deploy gates, with `resolveMigrationTool()`.
- Gate a deploy with `npx spinajs migrate-status` or `migrate-up --dry-run`, which exit `1` while anything is pending or failed, or with `migrator.Runner.status()` in a script.
- Keep `db.MigrationCheck` at `'fail'` in production; use `'warn'` only where an unmigrated boot is expected, such as local development.

## Patterns and antipatterns

```ts
// Don't: delete the failed row by hand; the half-applied change stays and nothing records it
await connection.del().from('spinajs_migration').where({ Migration: 'AddInvoiceDueDays_2026_10_02_09_00_00' });

// Do: fix the database, then record the truth
await migrator.Runner.resolve('AddInvoiceDueDays_2026_10_02_09_00_00', 'applied');
```

## Examples

### Block a deploy when the schema is not current

From a shell, `migrate-status` is the gate: it exits `1` while anything is pending or failed.

```sh
npx spinajs migrate-status --env production || exit 1
```

From a script, the boot check itself answers, without booting the application. `check()` honours `db.MigrationCheck` and `Migration.Check`: a `'warn'` connection is only logged and reported in `warned`, an `'off'` one is not read.

```ts sample
import { DI } from '@spinajs/di';
import { OrmMigrationGuard, PendingMigrationsException, resolveMigrationTool } from '@spinajs/orm';

export async function assertSchemaIsCurrent(): Promise<boolean> {
  // a tool boot: the Orm resolves on an unmigrated database and applies nothing
  const migrator = await resolveMigrationTool();

  try {
    // the tool's guard is the disabled one, but check() runs whatever Enabled says
    await (await DI.resolve(OrmMigrationGuard)).check(migrator.Orm);
    return true;
  } catch (err) {
    if (err instanceof PendingMigrationsException) {
      for (const m of [...err.pending, ...err.failed]) {
        console.error(`${m.connection}/${m.name}: ${err.failed.includes(m) ? 'FAILED' : 'pending'}`);
      }
      return false;
    }

    throw err;
  } finally {
    await migrator.Orm.dispose();
  }
}
```

### Roll back the last deploy on one connection

```ts sample
import { resolveMigrationTool } from '@spinajs/orm';

export async function rollbackLastDeploy(connection: string): Promise<string[]> {
  const migrator = await resolveMigrationTool();
  const rolledBack = await migrator.Runner.down(undefined, { connection });

  return rolledBack.map((m) => m.constructor.name);
}
```

## Related

- [Migrations](10-migrations.md): write a migration, choose its environment, configure the `Migration.*` keys.
- [`@spinajs/orm-cli`](../orm-cli/README.md): the commands `migrate-up`, `migrate-down`, `migrate-status`, `migrate-seed` and `migrate-resolve`.
- [Connections](01-connections.md): the other steps of `Orm.resolve()`.
- [Transactions](08-transactions.md): `driver.transaction()`, which the transaction modes use.
