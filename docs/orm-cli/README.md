# `@spinajs/orm-cli`

Migration commands for the `spinajs` bin: apply, seed, roll back, show the status, resolve a failed run, and create a migration by hand or from the models. All but `migrate-create` run the migration code of [`@spinajs/orm`](../orm/31-running-migrations.md#ormmigrator); this package adds argument checks, messages and exit codes.

## Install

```sh
npm install @spinajs/orm-cli
```

The package ships a config file that appends its command directory to `system.dirs.cli`. Installing it is enough for `spinajs migrate-status` to work; see [Command discovery](07-command-discovery.md).

## Features

### Commands

| Feature | What it does |
| --- | --- |
| [Applying migrations](01-applying-migrations.md) | Apply pending migrations and their seeds with `migrate-up`, or list them first |
| [Rolling back migrations](02-rolling-back-migrations.md) | Reverse the last applied batch with `migrate-down`, or one migration, or all of them |
| [Migration status](03-migration-status.md) | See what is pending or failed with `migrate-status`; its exit code works as a deploy gate |
| [Resolving failed migrations](04-resolving-failed-migrations.md) | Record with `migrate-resolve` whether a failed migration reached the database |
| [Scaffolding migrations](05-scaffolding-migrations.md) | Create a timestamped migration class file with `migrate-create`, without a database |
| [Generating migrations](09-generating-migrations.md) | Write a migration from model changes with `migrate-diff`; needs a build manifest |
| [Seeding](09-seeding.md) | Run the `data()` seeds of applied migrations again with `migrate-seed`, or skip them |

### Customizing

| Feature | What it does |
| --- | --- |
| [The CLI migrator](06-cli-orm.md) | Inspect or repair migrations in your own command or script, without the boot check |
| [Command discovery](07-command-discovery.md) | See how the `spinajs` bin finds the commands, and run them without the bin |
| [Customizing commands](08-customizing-commands.md) | Replace a shipped command, override one of its hooks, or write your own command |
| [Recipes](recipes/README.md) | Step-by-step guides: a deploy, a failed migration, a migration from model changes |

## Quick start

```sh
spinajs migrate-create --name CreateInvoices        # prints ./src/migrations/CreateInvoices_<timestamp>.ts
spinajs migrate-status                              # exit 1: CreateInvoices_... is pending
spinajs migrate-up                                  # applies it and runs its data() seed
spinajs migrate-status                              # exit 0; the application now boots
```

The same commands are plain DI classes, so a deploy script can run them without commander:

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { MigrateStatusCommand, MigrateUpCommand } from '@spinajs/orm-cli';
import { Log } from '@spinajs/log';

/** Applies pending migrations, then fails the deploy step if anything is still not applied. */
async function migrateAndCheck(): Promise<void> {
  await DI.resolve(Configuration);

  const result = await (await DI.resolve(MigrateUpCommand)).execute({});
  if (result?.tableCheckError) {
    throw result.tableCheckError;
  }

  await (await DI.resolve(MigrateStatusCommand)).execute();

  await Log.flushAll();
  process.exit(process.exitCode ?? 0);
}

void migrateAndCheck();
```

`migrate-up` is the deploy step. The application never migrates: its `Orm.resolve()` checks the tracking tables and fails with `PendingMigrationsException` while a migration is pending or failed ([Migrations: boot check](../orm/31-running-migrations.md#boot-check-diresolveorm)). Run `npx spinajs migrate-up` before the application starts; see [Applying migrations: in a deploy](01-applying-migrations.md#in-a-deploy).

## Not in this package

It does not decide what a migration run does: ordering, batching, locking, transactions and the tracking table live in [`@spinajs/orm`](../orm/README.md). The ORM does not depend on this package.

## Related packages

- [`@spinajs/orm`](../orm/README.md): the `MigrationRunner`, the migration service, the tracking table and the `@Migration` decorator. Read [Running migrations](../orm/31-running-migrations.md) for what each command does to the database.
- [`@spinajs/cli`](../cli/README.md): the `spinajs` bin, `CliCommand`, `@Command`, `@Option` and command discovery.
- [`@spinajs/configuration`](../configuration/README.md): merges this package's `system.dirs.cli` entry and consumes `--env`.
- `@spinajs/log-common`: every command except `migrate-status` and `migrate-diff` reports through the `ORM-CLI` logger; those two write to stdout and stderr.
