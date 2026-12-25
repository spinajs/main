# Recover from a failed migration

A migration threw halfway through a deploy, or the process running it was killed. The connection is now blocked and the application refuses to boot. Find the migration, decide what really reached the database, record that with `migrate-resolve`, and run again; or take the whole release back with `migrate-down`.

## When to use

- `migrate-up` exited with `255` and the next deploy refuses the connection.
- The application fails at boot with `PendingMigrationsException` naming a failed migration.
- `migrate-status` shows a line marked `!!` (`FAILED`) or `??` (`INTERRUPTED`).
- A release has to be reverted, schema included.

## What you need

- Packages: `@spinajs/orm-cli`, `@spinajs/orm` and a driver
- Read access to the database, to check what the failed migration changed
- The `--env` of the environment you repair, passed to every command

## Steps

1. Find the migration. `migrate-status` marks a failed line with `!!` and prints the two possible resolutions under the table, with the exact class name:

```bash
npx spinajs migrate-status --env production
```

```text
A FAILED migration blocks every later migrate-up on its connection. Establish whether the change actually
reached the database, then record that outcome so the connection is unblocked:

  AddInvoiceIndex_2026_12_10_09_00_00 ( default )
    migrate-resolve --name AddInvoiceIndex_2026_12_10_09_00_00 --applied       # the change IS in the database
    migrate-resolve --name AddInvoiceIndex_2026_12_10_09_00_00 --rolled-back   # the change is NOT in the database
```

2. Read why it failed. The error message and stack of the failed `up()` are in the `Logs` column of its row in the tracking table: the row whose `Migration` column holds the class name, in `spinajs_migration` unless the connection sets `Migration.Table`.

3. Check the schema by hand and bring it to one of two clean states. When the connection wraps migrations in a transaction (`Migration.Transaction.Mode` `PerMigration` or `PerRun`, on an engine with transactional DDL) and the migration does not opt out with `transaction = false`, a failed migration left nothing behind. Otherwise it may be half-applied: revert the partial change, or finish it by hand.

4. Record the outcome. Neither the CLI nor the ORM can tell which one is true; you state it.

```bash
# the change is NOT in the database: the migration becomes pending and runs on the next migrate-up
npx spinajs migrate-resolve --name AddInvoiceIndex_2026_12_10_09_00_00 --rolled-back --env production

# the change IS in the database: the migration is recorded as applied and never runs again
npx spinajs migrate-resolve --name AddInvoiceIndex_2026_12_10_09_00_00 --applied --env production
```

5. Fix the cause (bad data, a wrong column name in `up()`) and run the deploy step again:

```bash
npx spinajs migrate-up --env production
npx spinajs migrate-status --env production   # exit 0: the application boots again
```

6. Optionally, give the runbook one command for "repaired by hand, run it again". The shipped commands are DI classes, so a command of your own can call them and keep their checks, messages and exit codes:

```ts sample
import { DI } from '@spinajs/di';
import { CliCommand, Command, Option } from '@spinajs/cli';
import { MigrateResolveCommand, MigrateUpCommand } from '@spinajs/orm-cli';

// spinajs migrate-retry --name AddInvoiceIndex_2026_12_10_09_00_00 --env production
@Command('migrate-retry', 'Records a FAILED migration as rolled back, then runs it again with its data() seed')
@Option('-n, --name <name>', true, 'migration class name, as migrate-status prints it')
export class MigrateRetryCommand extends CliCommand {
  public async execute(options: { name: string }): Promise<void> {
    const resolve = await DI.resolve(MigrateResolveCommand);
    await resolve.execute({ name: options.name, rolledBack: true });

    const up = await DI.resolve(MigrateUpCommand);
    await up.execute({ name: options.name });
  }
}
```

Put it in a folder listed in `system.dirs.cli` ([Write your first command](../../cli/recipes/01-first-command.md)). Run it only after step 3: it states that the change is not in the database.

```mermaid
flowchart TD
  Failed[migrate-up exits 255] --> Status[migrate-status]
  Status --> Inspect[Read Logs and check the schema]
  Inspect --> Question{Is the change in the database?}
  Question -->|yes, complete| Applied[migrate-resolve --applied]
  Question -->|no, or partial change reverted| RolledBack[migrate-resolve --rolled-back]
  Applied --> Up[migrate-up]
  RolledBack --> Up
```

## How it works

A migration whose `up()` throws keeps its row in the tracking table with `FinishedAt` empty and the error in `Logs`. That row blocks every later `migrate-up` on its connection, and the application's boot check refuses it. `migrate-resolve` runs on `resolveCliMigrator()`, which boots without that check, so it can reach the blocked connection. It takes the connection's run lock, accepts only a failed or interrupted row, and stamps it applied or rolled back.

Details: [Resolving failed migrations](../04-resolving-failed-migrations.md), [Migrations: migration states](../../orm/31-running-migrations.md#migration-states), [Migrations: recovering from a failed run](../../orm/31-running-migrations.md#recovering-from-a-failed-run).

## Variations

- **An interrupted migration (`??`).** The process died before it recorded any outcome, or it lost its session lock (postgres, mysql, mssql) and still works. Make sure that it is gone before you run `migrate-up` or `migrate-resolve`. Nothing blocks, and the next `migrate-up` re-runs it from the top. When you know the first attempt completed, record it with `--applied` so it does not run twice.
- **Take back the last release.** `migrate-down` reverses the last applied batch, which is one `migrate-up` run, through each migration's `down()`. `--name` reverses one migration, `--all` every applied one, `--connection` limits either to one connection.

  ```bash
  npx spinajs migrate-down --env production                                                # the last batch
  npx spinajs migrate-down --name CreateInvoices_2026_12_11_14_30_00 --env production       # one migration
  ```

- **The schema was already changed by hand.** `migrate-down --fake` deletes the tracking rows without calling `down()`; `migrate-up --fake` records migrations as applied without calling `up()`.
- **Keep an audit trail of resolutions.** Replace `migrate-resolve` with a subclass that requires a ticket number and logs every call; see [Resolving failed migrations](../04-resolving-failed-migrations.md#migrateresolvecommand-keep-an-audit-trail-of-manual-resolutions).

## Pitfalls

- **`--applied` to get past an error.** It leaves the schema behind the tracking table, and nothing notices until a later migration or query fails. Check the schema first.
- **Editing a migration that is already applied.** `migrate-status` flags it with `[checksum mismatch - the file changed after it was applied]`, and the change never runs. Fix an applied migration with a new migration.
- **A failed migration whose class was deleted.** `migrate-resolve` refuses a migration it cannot find; delete its row from the tracking table by hand.
- **`migrate-down` without `--all`.** It reverses the last batch only. A short `Rolled back 1 migration(s)` is not a full teardown.
- **`migrate-down --name` warnings.** The migration service may warn that other rows of the batch have no registered class. Those rows are healthy; do not delete them.

## See also

- [Resolving failed migrations](../04-resolving-failed-migrations.md)
- [Rolling back migrations](../02-rolling-back-migrations.md)
- [Migration status](../03-migration-status.md)
- [Preview, apply and verify migrations in a deploy](01-migrate-in-a-deploy.md)
