# Migrations

Migrations change the database schema in ordered, tracked steps. Each migration is an `OrmMigration` class bound to one connection with `@Migration()`. They run from `npx spinajs migrate-up`, a deploy step before the application starts; the application never migrates.

This page shows how to write a migration and how the ORM finds it. To apply, roll back or repair migrations, see [Running migrations](31-running-migrations.md).

## How it works

### Discovery, at `Orm.resolve()`

1. `Orm.resolve()` creates the connections, then calls `Orm.discoverMigrations()`.
2. `discoverMigrations()` resolves every registered `MigrationSource` and merges what they return. Three ship by default:
   - `FilesystemMigrationSource` scans the directories in `system.dirs.migrations` (or the [fallback directories](#discovery-directories)) and imports each matching file.
   - `ManifestMigrationSource` returns the migrations listed in `app.manifest.json` when the effective manifest mode is not `off` ([details](#discovery-from-the-manifest)). In `require` mode `FilesystemMigrationSource` returns nothing.
   - `DiRegistryMigrationSource` returns every class `@Migration()` registered in the DI container under `__migrations__`, so migrations reached by a plain `import` count too.
3. For each entry, `resolveMigrationEnv()` reads the environment from the file name suffix (`parseMigrationFileEnv()`) and from the class's own `@Migration({ Env })`. When both are present and differ, it throws `OrmException`.
4. Entries sharing a class name merge into one. The same class found twice keeps one environment (`mergeMigrationEnv()`, which throws on two different ones) and prefers a real file path over the `<di>` sentinel. Two different classes with the same name log a warning, and the first one wins.
5. Entries whose environment is set and differs from the normalized `APP_ENV` are dropped. They never reach `orm.Migrations`, so `up`, `down` and `status` all ignore them.
6. `Orm.registerMigration()` checks each class name against `MIGRATION_FILE_REGEXP` and throws `OrmException` for a name without a valid `_yyyy_MM_dd_HH_mm_ss` timestamp.

`Orm.resolve()` then runs the [boot check](31-running-migrations.md#boot-check-diresolveorm), reads table info, wires relations and installs the model statics; see [Connections](01-connections.md).

### Deploying migrations

Migrations run from `npx spinajs migrate-up`, before the application starts. See [Running migrations](31-running-migrations.md#deploying-migrations).

## Writing a migration

| Member | Required | Called | Purpose |
| --- | --- | --- | --- |
| `up(connection: OrmDriver): Promise<void>` | yes | by `up()` | Apply the schema change through `connection`. |
| `down(connection: OrmDriver): Promise<void>` | yes | by `down()` | Undo `up()`. |
| `data(): Promise<void>` | no | by `OrmMigrator.migrate()` (`migrate-up`), for the migrations it applied; by `OrmMigrator.seed()` (`migrate-seed`), for the applied migrations | Seed data once every migration of the run is applied and the models hold the migrated columns. Must be safe to run again. |
| `transaction = false` | no | by the service | Run this migration outside any wrapping transaction. |

- The class name is the migration's identity: it is stored in the `Migration` column and must match `MIGRATION_FILE_REGEXP`, `<Name>_yyyy_MM_dd_HH_mm_ss`. The timestamp is the only ordering the runner has; equal timestamps fall back to the name.
- `transaction = false` is read from the instance, the prototype or a static property.
- Use the `OrmDriver` passed to `up()` and `down()`. Its schema builder is described in [Schema builder](09-schema-builder.md).
- `up()` runs in the migration tool, over an `Orm` that resolved before the run. The models' columns were read at that resolve, before `up()` created or changed their tables, and are re-read only after the last `up()` of the run. Change the schema through `connection` in `up()`; model work belongs in `data()`. A model write in `up()` to a table that did not exist when the `Orm` resolved throws (`model <Model>: table <table> ... was missing when the Orm read it ...`) and fails the migration; `connection.insert().into('<table>')` names its own columns and runs.
- `data()` runs after the touched models were re-read and may resolve any service that injects the `Orm`, such as a users or token store.
- Prefer the schema builder over raw SQL: raw SQL makes the run re-read every model of the connection.

### Environments

A migration belongs to every environment unless it is tagged:

| Declaration | Example | Belongs to |
| --- | --- | --- |
| No tag | `CreateInvoices_2026_10_06_09_00_00.ts` | every environment |
| File suffix | `SeedDemoCustomers_2026_10_07_09_00_00.local.ts` | `local` |
| Decorator option | `@Migration('default', { Env: 'local' })` | `local` |
| Both, agreeing | `.dev.ts` with `{ Env: 'development' }` | `dev` |

- Environments are compared after `normalizeEnvironment()`: `development` becomes `dev`, `production` becomes `prod`, an unset or empty `APP_ENV` is `prod`. Case is kept.
- `FilesystemMigrationSource` never imports a file tagged for another environment.
- These throw `OrmException`: a file with two tags (`Foo_..._00.dev.local.ts`), an empty tag (`Foo_..._00..ts`), a suffix and a decorator that disagree, and an `APP_ENV` outside `SAFE_ENV_NAME_REGEXP` (`[A-Za-z0-9_-]+`).
- `.test`, `.spec` and `.d.ts` middle segments are not environment tags.
- `Env` is read from the class's own `@Migration()` only. A subclass inherits its parent's connection, but not its environment.

### Discovery directories

`FilesystemMigrationSource` scans the directories in `system.dirs.migrations`. While the list is empty, it scans `DEFAULT_MIGRATION_DIRS`: `src/migrations`, `lib/migrations`, `dist/migrations`, `build/migrations` and `migrations`, under `process.cwd()`. A migration found at the same path, relative to its directory and without the extension, in more than one default directory (`src/migrations/X.ts` and `lib/migrations/X.js`) is imported once, from the first directory whose copy imports. Configured directories are all imported.

The scan is for the application's own migrations. An installed package registers its migrations when it is imported: its index exports them and `DiRegistryMigrationSource` returns them, so no package adds a directory to `system.dirs.migrations`. Such an entry would also turn the fallback directories off for every application that installs the package. In `migrate-up`, list the module that imports your packages in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration).

The fallback directories follow the working directory, whatever the folder is: a process started in a package's own folder, such as its tests, scans that package's `src/migrations` and `lib/migrations` with their subfolders, also the migrations an application gets only from an opt-in subpath. Set `system.dirs.migrations` in a process that must not load them.

In each directory it matches `**/!(*.*).{ts,js,cjs,mjs}` (no environment tag) and `**/*.<env>.{ts,js,cjs,mjs}`. It keeps only exports that extend `OrmMigration` and whose class name carries a timestamp.

| Import failure | Directory | Result |
| --- | --- | --- |
| `.ts` file | any | Skipped at trace level. A compiled deployment finds the `.js` copy. |
| other file | configured in `system.dirs.migrations` | `OrmException`, with the import error as `inner`. |
| other file | fallback directory | Warning; the migration is not registered. |

### Discovery from the manifest

`ManifestMigrationSource` reads the effective manifest mode and manifest from `effectiveManifestOf(container)`. In `off` mode, or `prefer` without a registered manifest, it returns nothing; `require` without a manifest throws `ManifestMissing`. Otherwise it returns the classes listed in `migrations` through `manifestFileFor`, in the scan's order: files without an environment tag first, then the current environment's, each sorted the way `glob` sorts (locale-aware, unlike the compiler's code-unit order). `system.dirs.migrations` does not apply: `spinajs build` decided which migrations of the app the manifest loads. A package's migrations are not listed: they are registered by importing the package, in every manifest mode ([what a fragment lists](../manifest/04-runtime-modes.md#modes)). A package that declares a `system.dirs.migrations` directory of its own is the exception; its entries are skipped when it is not installed. A listed migration that is neither exported by its file nor registered in DI throws `ManifestMissing`.

Like the scan, it never imports a file tagged for another environment and keeps only `OrmMigration` subclasses whose name carries the timestamp. The remaining environment filter (the `@Migration({ Env })` option) stays in `Orm.discoverMigrations()`.

### Migrations per placement

A table that exists once per placement of a connection (one schema per tenant) must not be created on the connection
itself. Mark its migration:

```ts
@Migration('default', { PerPlacement: true })
export class Invoice_2026_12_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('invoice', (t) => {
      t.int('Id').primaryKey();
    });
  }

  public down(connection: OrmDriver): Promise<void> {
    return connection.schema().dropTable('invoice');
  }
}
```

- `migrate-up`, `MigrationRunner.up()`, `status()`, `pending()` and the boot check skip a marked migration on its
  connection: it is never pending there.
- A run that names a placement connection applies the marked migrations of `connection`, and only those, on it:

```ts
const base = orm.Connections.get('default');
orm.addConnection('default#t_acme', { ...base.Options, Options: { ...base.Options.Options, Schema: ['t_acme'] } });
await new MigrationRunner(orm).up(undefined, { connection: 'default', placement: 'default#t_acme' });
await orm.removeConnection('default#t_acme');
```

- Give the placement connection the placement's schema alone as search path: the tracking table and the lock table
  are then created in that schema, and the run does not find the shared ones.
- Inside `up()` and `down()` use the driver you are handed, not model classes: a model looks its connection up, and
  that is not the placement connection of the run.
- A failed placement run leaves a FAILED row in the placement's tracking table, and later runs on that placement stop
  at it. Clear it with `runner.resolve(name, action, { connection, placement })`; without `placement`, `resolve()`
  does not reach a migration marked `PerPlacement` and throws that its connection is not configured.
- `migrate-up` asks a registered `PlacementMigrations` (none by default) after the unmarked migrations ran: when its
  `requested()` answers true, `run()` migrates the placements and `migrate-up` prints its report, one line per
  placement, and exits with 1 when one failed. With `--name`, `--connection` or `--fake` and placements requested, it
  applies nothing, not even the unmarked migrations, and exits with 1.
  `@spinajs/tenancy-orm` registers one that reads the tenant options of the command (`--tenant`, `--all-tenants`).
- Your own `PlacementMigrations` implements `requested(): boolean` and `run(): Promise<IPlacementMigrationReport>`.
  The report is `{ outcomes, aborted? }`: `aborted` says why the run stopped early, and each outcome (`IPlacementMigrationOutcome`) is
  `{ placement, status, executed, error? }` with the status `'migrated'`, `'current'` (nothing was pending),
  `'skipped'` or `'failed'`.

## Running migrations

`OrmMigrator`, `MigrationRunner`, rollback, the run lock, the tracking tables and what to do after a failed run have a page of their own: [Running migrations](31-running-migrations.md).

## Tests

`@spinajs/orm/testing` migrates a test database explicitly, as `migrate-up` migrates a deployed one:

```ts
import { DI } from '@spinajs/di';
import { migrateTestDatabase } from '@spinajs/orm/testing';

beforeEach(async () => {
  DI.clearCache();
  DI.register(TestConfiguration).as(Configuration);

  // before anything else resolves the Orm: an http app, a queue, an authz service
  const { orm, migrator, executed } = await migrateTestDatabase(DI.RootContainer);
});
```

`migrateTestDatabase(container = DI.RootContainer, options?: IMigrateTestDatabaseOptions): Promise<IMigratedTestDatabase>`:

1. refuses with `OrmException` (`... is a test helper and refuses to run ...`) when `NODE_ENV` is `production` or `APP_ENV` is `prod` or `production`. It reads the raw variables, because an unset `APP_ENV` counts as production elsewhere and every test process has one;
2. resolves `OrmMigrationGuard` with `[{ Enabled: false }]` in `container` and refuses with `OrmException` (`migrateTestDatabase() must run before anything resolves the Orm or OrmMigrationGuard in this container ( or after Orm, OrmMigrator and OrmMigrationGuard were uncached together, or DI.clearCache() ): the boot guard here is enabled, so the Orm was booted as an application boots it`) when the cached guard is enabled: something resolved the `Orm` or the guard in that container first;
3. resolves the migrator through `resolveMigrationTool(container)`, which refuses a cached `OrmMigrator` left over an `Orm` uncached alone;
4. calls `migrator.migrate()`, with seeds unless `options.seed` is `false`; it emits `orm.migrated` on the `Orm`'s container when done, which `@spinajs/configuration-db-source` sweeps its exposed options on;
5. with `db.StrictTableCheck` on, calls `orm.reloadTableInfo({ strict: true })`, so a model without a table fails the helper as it would fail a boot.

It resolves with `{ orm, migrator, executed }`. The database is then migrated and seeded, so a boot check run on it later finds nothing pending. Later `DI.resolve(Orm)` calls in `container` get the helper's `Orm`, booted without the check. A second call on the same cached container returns `executed: []`; after only `OrmMigrator` was uncached it runs again, over the cached `Orm`. To migrate again from scratch, uncache `Orm`, `OrmMigrator` and `OrmMigrationGuard` together, or call `DI.clearCache()`.

A harness that uncaches the `Orm` and `OrmMigrator` between tests uncaches `OrmMigrationGuard` with them: the guard is cached per container and keeps the options it was first resolved with.

A harness that boots an application `Orm` and then creates its tables by hand (`Runner.up()`, `new X().up(driver)`, or a fake driver with no tracking table) is refused by the boot check, because the migrations registered in the process are pending. Set `db.MigrationCheck: 'off'` in its configuration, or migrate with `migrateTestDatabase()` instead.

```ts
// Migrate with the helper
db: { Connections: [{ Name: 'default', Driver: 'orm-driver-sqlite', Filename: ':memory:' }] }
const { orm } = await migrateTestDatabase(DI.RootContainer);

// Or, for a harness that migrates by hand
db: { MigrationCheck: 'off', Connections: [{ Name: 'default', Driver: 'orm-driver-sqlite', Filename: ':memory:' }] }
```

The package's lint configuration bans `@spinajs/orm/testing` in `packages/*/src/**`, so framework code never ships it: static imports and re-exports, the deep `@spinajs/orm/lib/<format>/testing` path, a relative path to `orm/src/testing` (`./testing` inside `packages/orm/src`), and a dynamic `import()`, `require()` or `createRequire()(...)` call given one of those names as a string literal (`no-restricted-imports`, `no-restricted-syntax`). A module name computed at runtime escapes the rule; the helper's production refusal (step 1) is the runtime backstop. Applications migrate with `npx spinajs migrate-up` as a deploy step.

## Transaction modes

`Migration.Transaction.Mode` decides how `up()` and `down()` wrap migrations in `driver.transaction()`.

| `MigrationTransactionMode` | Wrapping |
| --- | --- |
| `None` (default) | No transaction. |
| `PerMigration` | One transaction per migration. |
| `PerRun` | One transaction per stretch of consecutive migrations on the connection. A migration with `transaction = false` splits the stretch and runs outside it. |

In every mode, a migration with `transaction = false` runs without a transaction. Under `PerRun`, a failure rolls back every migration of its stretch, and the failure row names the migration that threw. Engines that commit DDL implicitly, such as MySQL, keep schema changes despite the rollback; see [MySQL: DDL is not transactional](../orm-mysql/06-schema-views-and-events.md#ddl-is-not-transactional) and [Transactions](08-transactions.md).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Migration(connection, options?)` | class extending `OrmMigration` | `connection: string`: connection name from `db.Connections`. `options` (`IMigrationOptions`): `Env?: string`, the environment the migration belongs to; `PerPlacement?: boolean`, run it once per [placement](#migrations-per-placement) and never on the connection itself. | Records an `IMigrationDescriptor` (`Connection`, `Env`, `PerPlacement`, `SourceFile`) and registers the class in DI under `__migrations__`. |

- `SourceFile` is the file `@Migration()` was applied in, captured from the stack with [`captureSourceFile()`](../util/06-process-helpers.md#package-lib-folders) of `@spinajs/util`. A bundler that mangles paths leaves it `undefined`.
- Read the descriptor with `extractMigrationDescriptor()` (walks the prototype chain) or `extractOwnMigrationDescriptor()` (own class only).
- Decorating a subclass creates its own descriptor and leaves the parent's untouched.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.MigrationCheck` | `'fail' \| 'warn' \| 'off'` | `'fail'` | `'fail'`, `'warn'`, `'off'` | What the boot check does with a pending or failed migration: `'fail'` rejects `Orm.resolve()` with `PendingMigrationsException`, `'warn'` logs it and boots, `'off'` reads nothing. See [Boot check](31-running-migrations.md#boot-check-diresolveorm). |
| `db.Connections[].Migration.Check` | `'fail' \| 'warn' \| 'off'` | unset (`db.MigrationCheck`) | `'fail'`, `'warn'`, `'off'` | The same, for this connection; overrides `db.MigrationCheck`. |
| `db.StrictTableCheck` | `boolean` | `true` | `true`, `false` | Fail `Orm.resolve()`, after the boot check, when a registered model on any connection has no table. Checked under every `MigrationCheck` mode, `'warn'` and `'off'` included; skipped by a migration tool (`resolveMigrationTool()`). See [Connections](01-connections.md#configuration). |
| `db.Connections[].Migration.Table` | `string` | `spinajs_migration` | table name | Tracking table. The lock table is `<Table>_lock`. |
| `db.Connections[].Migration.Service` | `string` | unset (`DefaultMigrationService`) | DI token | `OrmMigrationService` implementation for this connection. |
| `db.Connections[].Migration.Transaction.Mode` | `MigrationTransactionMode` | `None` | `None`, `PerMigration`, `PerRun` | See [Transaction modes](#transaction-modes). |
| `db.Connections[].Migration.Lock.Enabled` | `boolean` | `true` | `true`, `false` | Guard runs with the lock table. |
| `db.Connections[].Migration.Lock.Timeout` | `number` (ms) | `30000` | positive integer | How long to wait for the lock before throwing. A session lock that finds a lock-table row of its own key unrefreshed waits for it up to 10.5 s past this, so a shorter value still takes the row over of a crashed run; against a live holder that still refreshes it, the run fails at that holder's next refresh, up to about 5 s past this. |
| `db.Connections[].Migration.Lock.StaleAfter` | `number` (ms) | `600000` | positive integer | Age after which a lock-table row counts as abandoned and is stolen. The holder refreshes it every `StaleAfter / 3`. This applies to unmarked rows (an earlier release, `Lock.Mode: 'table'`) and to rows marked under another key; a row a session lock wrote under this run's own key is taken over by the next holder of that lock once it goes 10 s unrefreshed instead, whatever its age. A session lock also takes its intervals from it: the row refresh every `min(StaleAfter / 3, 5 s)` and the session keep-alive every `min(StaleAfter / 3, 30 s)`. |
| `db.Connections[].Migration.Lock.Mode` | `'auto' \| 'table'` | `'auto'` | `'auto'`, `'table'` | `'auto'` takes the driver's `MigrationLock`; `'table'` forces the lock-table row, for PgBouncer transaction pooling and mysql multi-primary clusters. Any other value fails the run with an `OrmException`. |
| `system.dirs.migrations` | `string[]` | `[]` (fallback directories) | directory paths | Directories `FilesystemMigrationSource` scans. A non-empty value replaces the fallbacks. |
| `process.env.APP_ENV` | `string` | unset (`prod`) | `[A-Za-z0-9_-]+` | Environment the process runs as; selects tagged migrations. |

- `'warn'` boots over pending migrations, but a pending migration that creates a registered model's table still fails the boot through `db.StrictTableCheck`, with `Missing tables (db.StrictTableCheck): ...`. For local development over such migrations, run `migrate-up` after pulling, or set `db.StrictTableCheck: false` as well.
- `db.Connections[].Migration.OnStartup` is refused: a configuration that sets it, `true` or `false`, fails the boot (step 3 of [Boot check](31-running-migrations.md#boot-check-diresolveorm)) whatever the `MigrationCheck` mode. Leave the key out and run `npx spinajs migrate-up` as a deploy step.
- A custom `Migration.Service` must honour the `readOnly` option of `status()`, which the boot check passes. One that ignores it may run its own DDL, such as creating its tracking table, at every application boot. Make its `status()` honour `readOnly`.

```ts
import { MigrationTransactionMode } from '@spinajs/orm';

export default {
  db: {
    MigrationCheck: 'fail',
    Connections: [
      {
        Name: 'default',
        Driver: 'orm-driver-mysql',
        Host: '127.0.0.1',
        Database: 'shop',
        Migration: {
          Table: 'spinajs_migration',
          Transaction: { Mode: MigrationTransactionMode.PerMigration },
          Lock: { Enabled: true, Timeout: 30_000, StaleAfter: 600_000 },
        },
      },
    ],
  },
  system: {
    dirs: {
      migrations: ['lib/migrations'],
    },
  },
};
```

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `OrmMigrationService` | Per-connection storage, locking, run, rollback, status and resolve. Contract: `ensureStorage()`, `up()`, `down()`, `status()`, `resolve()`. | `DefaultMigrationService` | Register a subclass under a string token and set `Migration.Service` to it. |
| `MigrationLock` | One connection's migration run lock: `acquire()`, `isHeld()`. | `TableMigrationLock`, registered by `OrmDriver.resolve()` | Register a subclass over `MigrationLock` in the driver's `resolve()`, see [A driver's own lock](31-running-migrations.md#a-drivers-own-lock). |
| `MigrationSource` | Discovers migration classes; never constructs or runs them. | `FilesystemMigrationSource`, `ManifestMigrationSource` and `DiRegistryMigrationSource`, all active | Add a source with `@Injectable(MigrationSource)`; every registered source is merged. |
| `OrmMigrator` | `migrate()`, `seed()`, `plan()` and the data phase over one `Orm`; owns `Runner`. Never resolved by the `Orm`. | `OrmMigrator` | Not overridden. Get it from `resolveMigrationTool()`. |
| `OrmMigrationGuard` | The boot check: `Enabled`, `check(orm): Promise<IMigrationGuardReport>` (`pending`, `failed`, `warned`). `@PerChildInstance()`: one per DI container. | `OrmMigrationGuard` | Not overridden. Configured with `db.MigrationCheck` and `Migration.Check`; resolved with `[{ Enabled: false }]` before the `Orm` by `resolveMigrationTool()`. |
| `MigrationRunner` | Cross-connection planning and ordering; `OrmMigrator.Runner`. | `MigrationRunner` | Not resolved through DI. Construct one over any `IMigrationRunnerHost` (`Migrations`, `Connections`, optional `Models` for the touched report) for tooling or tests. |
| `PlacementMigrations` | Migrates the placements of a connection after `migrate-up` applied the unmarked migrations: `requested()`, `run()`. | None | Register a class over it; see [Migrations per placement](#migrations-per-placement). |

`DefaultMigrationService` also has `applied()`, which returns the raw applied rows of its connection.

Types and constants you meet when you write one of these:

| Name | What it is |
| --- | --- |
| `IMigrationUnit` | One migration handed to a service: `name`, `created` (luxon `DateTime`), `type`. |
| `IMigrationRunOptions`, `IMigrationDownOptions`, `IMigrationStatusOptions` | Options of a service's `up()`, `down()` (adds `all`) and `status()` (`readOnly`). |
| `IMigrationLockRequest` | What `MigrationLock.acquire()` gets: `key`, `lockTable`, `timeout`, `staleAfter`. |
| `IMigrationLockSession` | The session a `SessionMigrationLock` subclass opens in `openSession()`: `name`, `tryLock()`, `isLocked()`, `unlock()`, `close()`. The subclass also implements `isLockedByAnySession()`. |
| `IPendingMigration` | `{ name, connection }`, an entry of `PendingMigrationsException.pending` and `failed`. |
| `pendingMigrationsMessage(pending, failed)` | The text of that exception. |
| `IOrmMigrationGuardOptions` | `{ Enabled?: boolean }`, the constructor argument of `OrmMigrationGuard`. |
| `MigrationCheckMode` | `'fail' \| 'warn' \| 'off'`. |
| `MIGRATION_TABLE_NAME` | `'spinajs_migration'`. |
| `MIGRATION_LOCK_TIMEOUT`, `MIGRATION_LOCK_STALE_AFTER` | The defaults `30_000` and `600_000`. |
| `MIGRATION_DI_SOURCE` | `'<di>'`, the file name of a migration whose source file is unknown. |

```ts sample
import { DI } from '@spinajs/di';
import { DefaultMigrationService, IMigrationRunOptions, IMigrationUnit, OrmException, OrmMigration } from '@spinajs/orm';

/** Refuses schema changes outside the 02:00-05:00 UTC maintenance window. */
export class MaintenanceWindowMigrationService extends DefaultMigrationService {
  public async up(units: IMigrationUnit[], options?: IMigrationRunOptions): Promise<OrmMigration[]> {
    const hour = new Date().getUTCHours();

    if (units.length > 0 && !options?.fake && (hour < 2 || hour >= 5)) {
      throw new OrmException(`Refusing ${units.length} migration(s) outside the maintenance window`);
    }

    return super.up(units, options);
  }
}

// Then set db.Connections[n].Migration.Service to 'maintenance-window-migrations'
DI.register(MaintenanceWindowMigrationService).as('maintenance-window-migrations');
```

## Important behaviour

- A migration on a `db.Aliases` name whose target connection does not exist is skipped with a warning, like one on an unknown connection.
- `data()` runs in `OrmMigrator.migrate()` (`migrate-up`), for the migrations that call applied, never with `fake` or `skipSeed`, and in `OrmMigrator.seed()` (`migrate-seed`). `Runner.up()` never calls it.
- When a run applies M1 and then fails on M2, M1 is recorded as applied but its `data()` never runs, on that run or any later one. Nothing reports it. `migrate-seed --name M1` (`OrmMigrator.seed({ name })`) runs it afterwards.
- A migration naming a connection that is not configured is skipped with a warning, not an error.

## Best practices

- Scaffold migrations with `migrate-create`, which stamps the class name with the current time, and never rename an applied migration: the name is the row key.
- Write `data()` so that running it twice is harmless, for example with `InsertBehaviour.InsertOrIgnore`.
- Use `PerMigration` or `PerRun` on engines with transactional DDL, and mark the statements that cannot run in a transaction with `transaction = false`.

## Patterns and antipatterns

```ts
// Don't: the models were read before up() created their table, and are re-read only after the last up()
public async up(connection: OrmDriver): Promise<void> {
  await connection.schema().createTable('invoices', (table) => { /* ... */ });
  await (await DI.resolve(InvoiceStore)).seedDefaults();
}

// Do: schema through connection in up(); services and model statics in data()
public async up(connection: OrmDriver): Promise<void> {
  await connection.schema().createTable('invoices', (table) => { /* ... */ });
}

public async data(): Promise<void> {
  await (await DI.resolve(InvoiceStore)).seedDefaults();
}
```

```ts
// Don't: no timestamp in the name; Orm.resolve() throws for the whole application
@Migration('default')
export class CreateInvoices extends OrmMigration { /* ... */ }

// Do
@Migration('default')
export class CreateInvoices_2026_10_06_09_00_00 extends OrmMigration { /* ... */ }
```

```ts
// Don't: data() inserts unconditionally; any rerun or partial seed duplicates rows
public async data(): Promise<void> {
  await Currency.insert([{ Code: 'EUR' }, { Code: 'USD' }]);
}

// Do: seed idempotently. Model.insert() takes a behaviour for one row, not for an array.
public async data(): Promise<void> {
  for (const row of [{ Code: 'EUR' }, { Code: 'USD' }]) {
    await Currency.insert(row, InsertBehaviour.InsertOrIgnore);
  }
}
```

```ts
// Don't: the suffix and the decorator disagree; discovery throws OrmException
// file: SeedDemoCustomers_2026_10_07_09_00_00.local.ts
@Migration('default', { Env: 'dev' })
export class SeedDemoCustomers_2026_10_07_09_00_00 extends OrmMigration { /* ... */ }

// Do: declare the environment once
// file: SeedDemoCustomers_2026_10_07_09_00_00.local.ts
@Migration('default')
export class SeedDemoCustomers_2026_10_07_09_00_00 extends OrmMigration { /* ... */ }
```

## Examples

### Create the invoices table

```ts sample
import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

@Migration('default')
export class CreateInvoices_2026_10_06_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('invoices', (table) => {
      table.increments('Id');
      table.string('Number', 32).notNull().unique();
      table.int('customer_id').notNull();
      table.decimal('Total', 10, 2).notNull();
      table.dateTime('IssuedAt').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('invoices').ifExists();
  }
}
```

### Seed demo customers on developer machines only

```ts sample
import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

@Migration('default', { Env: 'local' })
export class SeedDemoCustomers_2026_10_07_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection
      .insert()
      .into('customers')
      .values([
        { Email: 'alice@example.test', Name: 'Alice' },
        { Email: 'bob@example.test', Name: 'Bob' },
      ]);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.del().from('customers').where('Email', 'like', '%@example.test');
  }
}
```

### Build an index outside the migration transaction

```ts sample
import { Migration, OrmMigration, OrmDriver } from '@spinajs/orm';

@Migration('default')
export class IndexInvoicesByCustomer_2026_10_08_09_00_00 extends OrmMigration {
  // Opts out of PerMigration / PerRun wrapping for this migration only
  public transaction = false;

  public async up(connection: OrmDriver): Promise<void> {
    await connection.index().name('invoices_customer_idx').table('invoices').columns(['customer_id', 'IssuedAt']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.index().name('invoices_customer_idx').table('invoices').drop();
  }
}
```

### Seed an admin account with migrate-up

`npx spinajs migrate-up` applies `CreateAccounts_2026_10_21_09_00_00` and then runs its `data()`; `npx spinajs migrate-seed --name CreateAccounts_2026_10_21_09_00_00` runs the seed again, which `orIgnore()` makes harmless.

```ts sample
import { AsyncService, Autoinject, DI } from '@spinajs/di';
import { Migration, Orm, OrmDriver, OrmMigration } from '@spinajs/orm';

/** An ORM-backed service: it injects the Orm. */
export class AdminAccounts extends AsyncService {
  @Autoinject(Orm)
  protected Orm: Orm;

  public async ensure(email: string): Promise<void> {
    await this.Orm.Connections.get('default')!.insert().into('accounts').values({ Email: email, Role: 'admin' }).orIgnore();
  }
}

@Migration('default')
export class CreateAccounts_2026_10_21_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('accounts', (table) => {
      table.increments('Id');
      table.string('Email', 255).notNull().unique();
      table.string('Role', 32).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('accounts').ifExists();
  }

  public async data(): Promise<void> {
    // runs after every migration of the run is applied and the touched models are re-read
    await (await DI.resolve(AdminAccounts)).ensure('admin@example.test');
  }
}
```

### Ship migrations from a plugin package

```ts sample
import { ClassInfo, Injectable } from '@spinajs/di';
import { Migration, MigrationSource, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('default')
export class CreateBillingPlans_2026_10_09_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('billing_plans', (table) => {
      table.increments('Id');
      table.string('Code', 64).notNull().unique();
      table.decimal('MonthlyPrice', 10, 2).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('billing_plans').ifExists();
  }
}

/** Lists the plugin's migrations explicitly instead of relying on a directory scan. */
@Injectable(MigrationSource)
export class BillingPluginMigrationSource extends MigrationSource {
  public async getMigrations(): Promise<Array<ClassInfo<OrmMigration>>> {
    return [CreateBillingPlans_2026_10_09_09_00_00].map((type) => ({ file: 'billing-plugin', name: type.name, type }));
  }
}
```

## Related

- [Running migrations](31-running-migrations.md): deploy, roll back, lock and repair a run.
- [Schema builder](09-schema-builder.md): the statements a migration's `up()` and `down()` issue.
- [Connections](01-connections.md): `db.Connections`, `OrmDriver` and the `Orm` bootstrap.
- [Transactions](08-transactions.md): `driver.transaction()`, which the transaction modes use.
- [Model API](03-model-api.md): the model statics `data()` seeds with.
- [`@spinajs/orm-mysql` migrations](../orm-mysql/06-schema-views-and-events.md#migrations): non-transactional DDL on MySQL.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md): dialect limits that affect `up()` and `down()`.
- To write a migration from the difference between your models and a database, see `spinajs migrate-diff` in [orm-cli: generating migrations](../orm-cli/09-generating-migrations.md) and the rules in [schema diff](19-schema-diff.md).
