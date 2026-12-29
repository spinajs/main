# Preview, apply and verify migrations in a deploy

A SpinaJS application never migrates itself: its boot refuses to start while a migration is pending. Make migrations one step of your deploy pipeline instead: preview what will run, hand the plan to an approval step, apply it once for every replica, and fail the deploy when the result would not boot.

## When to use

- A release may carry migrations, and they must be in the database before the new version starts.
- Someone approves schema changes before they reach production.
- Several replicas or init containers start at the same time and each one could try to migrate.

## What you need

- Packages: `@spinajs/orm-cli` (adds the `migrate-*` commands to the `spinajs` bin of `@spinajs/cli`), `@spinajs/orm` and a driver
- Migrations written as in [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- A built app; run every command from its folder, with the `--env` the app runs with
- For step 2: a folder listed in `system.dirs.cli` ([Write your first command](../../cli/recipes/01-first-command.md))

## Steps

1. Preview the run. `migrate-up --dry-run` prints what would be applied, in order, and applies nothing. It takes no lock and creates no table.

```bash
npx spinajs migrate-up --dry-run --env production
```

```text
Would apply 2 migration(s), in this order ( BATCH  CONNECTION  MIGRATION ):
  7  default  AddCustomerPhone_2026_12_10_09_00_00
  7  default  CreateInvoices_2026_12_11_14_30_00
```

It exits `0` with `Nothing to apply`, and `1` when a migration would run or a `FAILED` one blocks the run. A command that could not run at all exits `255`, so a pipeline can tell the three apart:

```bash
set +e
npx spinajs migrate-up --dry-run --env production
code=$?
set -e

case $code in
  0) echo "no migrations in this release" ;;
  1) echo "migrations pending: wait for approval" ;;
  *) echo "could not read the migration state"; exit $code ;;
esac
```

2. Hand the plan to an approval step as a file. The dry run prints text for people; a command of your own can write the same plan as JSON. `resolveCliMigrator()` gives it the migrator the shipped commands use, booted without the application's boot check.

```ts sample
import * as fs from 'node:fs';
import { CliCommand, Command, Option } from '@spinajs/cli';
import { resolveCliMigrator } from '@spinajs/orm-cli';

// spinajs migrate-plan --out plan.json --env production
@Command('migrate-plan', 'Writes what migrate-up would apply as JSON; exits 1 when anything would run')
@Option('-o, --out <path>', false, 'file the plan is written to', 'migration-plan.json')
@Option('-c, --connection [connection]', false, 'plan one connection, by name')
export class MigratePlanCommand extends CliCommand {
  public async execute(options: { out: string; connection?: string }): Promise<void> {
    const migrator = await resolveCliMigrator();
    const plan = await migrator.plan({ connection: options.connection });

    const document = {
      apply: plan.filter((e) => !e.failed).map((e) => ({ name: e.name, connection: e.connection, batch: e.batch })),
      blockedBy: plan.filter((e) => e.failed).map((e) => ({ name: e.name, connection: e.connection })),
    };
    fs.writeFileSync(options.out, JSON.stringify(document, null, 2));

    if (plan.length > 0) {
      process.exitCode = 1;
    }
  }
}
```

The file goes to `--out`, not stdout: the bin's own log lines also go to stdout and would break the JSON.

3. Apply the migrations once, before the new version starts: a release step of your platform, a pipeline job, or an init container.

```bash
npx spinajs migrate-up --env production
```

`migrate-up` applies the pending migrations in timestamp order across connections, then runs the `data()` seeds of the ones it applied. Replicas that run it at the same time are safe: each run holds one lock per connection, so the others wait and then find nothing pending. On postgres, mysql and mssql there are two exceptions: the connection that holds the lock breaks during a migration, or a replica still runs version 3.0.28 or earlier. See [Session locks](../../orm/31-running-migrations.md#session-locks-postgres-mysql-and-mssql).

| Exit code | Meaning | What the deploy does |
| --- | --- | --- |
| `0` | Applied, or nothing was pending | Continue |
| `1` | Applied, but a registered model still has no table, so the app would not boot (`db.StrictTableCheck`) | Stop; add the missing migration |
| `255` | A migration or a seed threw, a `FAILED` migration blocks the connection, or a name was wrong | Stop; see [Recover from a failed migration](02-recover-from-a-failed-migration.md) |

4. Verify before you switch traffic. `migrate-status` prints one line per migration per connection and exits `1` while anything is pending, rolled back, interrupted or failed.

```bash
npx spinajs migrate-status --env production
```

```text
   STATE        BATCH  APPLIED AT               CONNECTION MIGRATION
   applied          7  2026-12-12T08:02:11.000Z default    AddCustomerPhone_2026_12_10_09_00_00
   applied          7  2026-12-12T08:02:12.000Z default    CreateInvoices_2026_12_11_14_30_00

2 migration(s): 2 applied, 0 pending, 0 rolled back, 0 interrupted, 0 failed, 0 with a checksum mismatch
```

Rely on the exit code, not on words in the output. `--json` prints the same report as one JSON document.

## How it works

Every command resolves its migrator through `resolveCliMigrator()`, which boots the `Orm` in tool mode: no boot check, nothing applied on its own. The commands then call `OrmMigrator`: `plan()` for `--dry-run`, `migrate()` for `migrate-up`, `Runner.status()` for `migrate-status`. Ordering, batches, locks and transactions belong to `@spinajs/orm`; `@spinajs/orm-cli` adds argument checks, operator messages and exit codes. The application's own `DI.resolve(Orm)` runs the boot check and fails with `PendingMigrationsException` while anything is pending or failed.

Details: [Applying migrations](../01-applying-migrations.md), [Migration status](../03-migration-status.md), [The CLI migrator](../06-cli-orm.md), [Migrations: locking](../../orm/31-running-migrations.md#locking).

## Variations

- **Seed after the rollout.** `migrate-up --skip-seed` applies without running `data()`; `migrate-seed` runs the seeds of every applied migration later, or one with `--name`. Seeds run again each time, so write them to be safe to rerun. See [Seeding](../09-seeding.md).
- **One connection at a time.** `migrate-up --connection reporting` and `migrate-status --connection reporting` touch and report only that connection, by name or alias.
- **Adopt migrations on an existing database.** When the schema is already there, `migrate-up --fake` records the pending migrations as applied without calling `up()` or `data()`. Run `--dry-run` first to see what it would record.
- **Run the commands from a script.** The commands are DI classes: `(await DI.resolve(MigrateUpCommand)).execute({})`, as in the [package README](../README.md#quick-start).
- **Require a confirmation in production.** Replace `migrate-up` with a subclass that checks an environment variable first; see [Applying migrations](../01-applying-migrations.md#migrateupcommand-refuse-to-migrate-production-without-a-confirmation).

## Pitfalls

- **Migrating from the application's start-up.** Every replica would wait for the migration lock before it serves. Run `migrate-up` once per deploy.
- **A narrowed run skips the table check.** `migrate-up --name` or `--connection` never exits `1` for a model without a table. Run the deploy step without them.
- **A seed that throws after the migrations were applied.** `migrate-up` exits `255`, but the migrations stay recorded and the next run finds nothing pending. Fix the seed and run `migrate-seed --name <migration>`.
- **A different environment.** Without `--env` the command reads the default configuration and may migrate another database. Pass the same `--env` to every step.
- **PgBouncer in transaction pooling, or a mysql multi-primary cluster.** Set `Migration.Lock.Mode: 'table'` on the connection before the first parallel run ([Migrations: locking](../../orm/31-running-migrations.md#locking)).

## See also

- [Applying migrations](../01-applying-migrations.md)
- [Migration status](../03-migration-status.md)
- [Customizing commands](../08-customizing-commands.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
