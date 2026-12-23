# Generate a migration from your model changes

You added a column and an index to a model and now need the migration that creates them. `migrate-diff` compares the schema your models declare with a live database and writes that migration for you, or prints its DDL, or fails CI when a model changed without one.

## When to use

- A model gained columns, indexes or a new table, and writing the migration by hand is repetitive.
- You want to see the DDL a change produces on your database before you commit it.
- CI should fail when someone changes a model and forgets the migration.

## What you need

- Packages: `@spinajs/orm-cli`, `@spinajs/orm` and a driver, `@spinajs/compiler` for `spinajs build`
- A database migrated to the current migrations: a local one to generate against, a CI one to check against
- Models that state their columns with `@Column` where the TypeScript type is not enough ([Schema diff](../../orm/19-schema-diff.md))

## Steps

1. Change the model. Here `Phone` and its index are new:

```ts sample
import { Column, Connection, Index, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('customers')
@Index(['Phone'], { name: 'customers_phone_idx' })
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 255 })
  public Name: string;

  @Column({ family: 'text', length: 32 })
  public Phone: string;
}
```

2. Rebuild the app manifest. `migrate-diff` reads the models from `app.manifest.json`, not from the source, so a stale manifest gives a stale diff.

```bash
npx spinajs build
```

3. Preview the DDL for the connection's dialect. Nothing is written and nothing runs on the database:

```bash
npx spinajs migrate-diff --sql --env local
```

4. Write the migration. The argument is the class-name prefix; the command appends the timestamp and prints the file path on stdout:

```bash
npx spinajs migrate-diff AddCustomerPhone --env local
```

```text
src/migrations/AddCustomerPhone_2026_12_12_10_15_00.ts
```

The file is an `@Migration('default')` class over the schema builder. `up()` creates tables, then adds, alters and indexes columns; `down()` reverses what was created and added. Review it like hand-written code and commit it.

5. Apply it as any other migration: `npx spinajs migrate-up` ([Preview, apply and verify migrations in a deploy](01-migrate-in-a-deploy.md)).

6. Catch a missing migration in CI. Migrate the CI database with the committed migrations, then compare it with the models. `--check` writes nothing, prints one line per difference and exits `1` when there is any:

```bash
npx spinajs build
npx spinajs migrate-up --env ci
npx spinajs migrate-diff --check --env ci
```

## How it works

`migrate-diff` boots the `Orm` like the other migration commands, through `resolveCliMigrator()` without the boot check, so it works while tables are still missing. It builds the target schema from the models in the manifest that map to the connection (by its name, an alias, or no connection for `default`), reads the live tables with the driver's introspection, and diffs the two. Models may be partial: a live column no model declares is reported and never dropped.

stdout carries only the result (the file path, the DDL or the change list), so a script can read it. Diagnostics (`MIG001` to `MIG008`) go to stderr; an error diagnostic stops the command with exit code `1` and writes nothing.

Details: [Generating migrations](../09-generating-migrations.md), [Schema diff](../../orm/19-schema-diff.md).

## Variations

- **Drop columns removed from the models.** Keep the manifest of the release the database was generated from and pass it with `--base previous.manifest.json`: a column it declared and the current models do not becomes a drop. Drop an undeclared column explicitly with `--prune customers.LegacyCode`.
- **Run destructive steps.** Drops, narrowed types and a `NOT NULL` column without a default on a table with rows are `DESTRUCTIVE`. They are written as comments, and listed on stderr as `commented out: ...`, until you pass `--allow-destructive`.
- **Leave out models of packages you do not use.** The manifest lists the models of every package your dependencies reach. `--exclude-package @spinajs/scheduler` drops one package's models; `--package @spinajs/users,@spinajs/teams` keeps only the app's own models and the named packages.
- **Another connection or folder.** `--connection reporting` compares that connection; `--out` writes the file elsewhere. A migration written inside a library package must be re-exported from its index, or no application finds it.

## Pitfalls

- **Generating from a stale manifest.** Run `spinajs build` after every model change; otherwise the diff describes the previous models.
- **Comparing against the wrong database.** The diff is against whatever `--env` and `--connection` point at. A database behind the committed migrations makes the new file repeat their changes.
- **Expecting defaults and primary keys to be compared.** They are emitted when a table or column is created, but a change to them is not detected. Write that migration by hand.
- **sqlite column changes with foreign keys on.** sqlite alters a column by rebuilding the table; when another table references it and the connection enforces foreign keys, `MIG006` stops the command. The workaround is in [Generating migrations](../09-generating-migrations.md).
- **Two runs in the same second.** They produce the same class name; the second run fails instead of overwriting the first file. Run it again.

## See also

- [Generating migrations](../09-generating-migrations.md)
- [Schema diff](../../orm/19-schema-diff.md)
- [Scaffolding migrations](../05-scaffolding-migrations.md): an empty migration to fill by hand
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- [Gate a CI pipeline on spinajs commands](../../cli/recipes/08-gate-ci.md)
