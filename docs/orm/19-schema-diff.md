# Schema diff: models to migrations

`@spinajs/orm` can compare the schema your models declare with a live database and describe the difference. `spinajs migrate-diff` (`@spinajs/orm-cli`) is the command; the functions below are what it runs.

## Models may be partial

A model declares the columns the app uses; the table may have more (a column another package's migration added, a legacy or shared table). The rules:

1. **One target per table.** Every model mapped to the same table on the same connection contributes its columns; the target is their union. Two models declaring one column with different specs, or one unique index with different NULL handling (`nullsNotDistinct`), is `MIG001` (error). An inferred spec (a column whose `@Column` states no `family`, or that has no `@Column`: the family comes from the TypeScript type) yields to an explicit one of the same family; its flags (`unique`, `default`, …) are explicit and must agree.
2. **Unmanaged columns.** A live column no model declares is listed (`MIG002`, info) and never dropped.
3. **Drops** are proposed only when the column was declared in the `--base` manifest and is gone now, when the model is `@Model('t', { columns: 'exhaustive' })`, or for `--prune t.column`. Every drop is `DESTRUCTIVE`. The same three triggers apply to a table no model maps: a table the `--base` manifest mapped and no current model maps is a `DESTRUCTIVE` `dropTable`; a live table no model maps is otherwise never touched.
4. An unmanaged column that is `NOT NULL` without a default makes model inserts fail: `MIG004` (warning) names the models.
5. **Altering a declared column changes only what the model states.** An inferred column keeps its live `NOT NULL`; a column without `@Column({ default })` keeps its live default; the generated `modify()` call carries them, because the dialect compilers rebuild the whole column definition otherwise.

## What is compared

| Aspect | Compared for | Notes |
|---|---|---|
| Existence | every declared column | missing → added |
| Family (`integer`, `text`, `datetime`, …) | every declared column | integer → bigint is safe; any other change is `DESTRUCTIVE` |
| Length | explicit `@Column({ length })` | only where the driver reports lengths (postgres, mssql, mysql for `varchar(n)` and `char(n)`); sqlite reports none, so `MIG003` |
| Nullability | explicit `@Column` | never for sqlite booleans, which sqlite always creates `NOT NULL` |
| Indexes, unique columns | `@Index`, `@Column({ unique })` | needs `schema().tableIndexes()` (the driver's `tableIndexes` flag), otherwise `MIG003`; `@Index(..., { unique: true, nullsNotDistinct: true })` is created with `NULLS NOT DISTINCT` where the profile declares `nullsNotDistinct` and is an error (`MIG008`) elsewhere, since a plain unique index there lets an upsert with a `NULL` member insert a duplicate; a live index on the same columns whose NULL handling differs is replaced (dropped, then created) as one `DESTRUCTIVE` change, because creating it fails on rows equal but for a `NULL` member (a live unique that is a PostgreSQL constraint cannot be dropped with `DROP INDEX`: replace it by hand with `ALTER TABLE ... DROP CONSTRAINT`); an expression or prefix index (`lower(email)`, MySQL `email(10)`) is not compared: it is listed as `MIG007` (info), never counts as a declared index and is never dropped, and a declared index whose name it holds is not added |
| Foreign keys | `@BelongsTo` with a foreign key | created with a new table only; one missing on an existing table is `MIG005` |
| Defaults, primary keys | not compared | emitted when a table or column is created |

Adding a `NOT NULL` column without a default to a table that has rows, narrowing a type or a length, and setting `NOT NULL` on a table with rows are `DESTRUCTIVE`.

## Native types come from the driver

A live column reports a native type (`int4`, `nvarchar`, `TEXT`). Which families it can hold is not known to `@spinajs/orm`: each driver states it in the profile it declares with `@SqlDialect` (the same profile `spinajs doctor` reads for raw SQL):

| Member | Meaning |
|---|---|
| `nativeTypes` | Native type, lower case and without its size, to the families it can hold, such as `{ varchar: ['text', 'enum'], int4: ['integer'] }` |
| `untrustedNullability` | Families whose live `NOT NULL` says nothing about the model; sqlite lists `boolean` |
| `caseInsensitiveIdentifiers` | The database compares unquoted identifiers ignoring case, so table and column names match ignoring case (`Id` and `id` are one column) and the generated code keeps the model's spelling; sqlite, mysql and mssql set it. Postgres and PGlite do not: the drivers quote names there, so `name` and `Name` are two columns |
| `unboundedText` | A text column's declared length is not enforced, so re-stating one on a modify is not `DESTRUCTIVE`; sqlite sets it. A `binary` length still is |
| `nullsNotDistinct` | A unique index can treat NULLs as equal (`NULLS NOT DISTINCT`), so an `@Index` flagged `nullsNotDistinct` is created that way (`MIG008` otherwise) and, in manifest mode, takes part in the upsert target; postgres and PGlite set it. A PostgreSQL server older than 15 rejects the statement when the migration runs |
| `alterColumnRebuildsTable` | A column is altered by rebuilding its table, which fails while foreign keys are enforced and another table references it (`MIG006`); sqlite sets it. A driver that sets it should also answer `schema().foreignKeysEnforced()` and set the `foreignKeyEnforcement` flag, or `MIG006` never fires for it |

A type the profile does not list is not compared (`MIG003`), and without a profile no type is compared. A third-party driver adds the members that hold for its database to its own profile; the shipped drivers (`@spinajs/orm-postgres`, `-pglite`, `-sqlite`, `-mysql`, `-mssql`) list the types their schema builder creates.

## API

```ts
import type { Diagnostic } from '@spinajs/manifest';
import { buildTargetSchema, diffSchema, sqlDialectOf } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

const diagnostics: Diagnostic[] = [];
const target = buildTargetSchema(manifest, ['default'], diagnostics);                     // MIG001
const changes = diffSchema(target, columns, extras, { dialect: sqlDialectOf(SqliteOrmDriver), diagnostics });   // MIG001 (case-folded twins), MIG002–MIG008
```

`columns` maps each table to its `schema().tableInfo()` descriptors; `extras` maps it to its `schema().tableIndexes()`, `schema().tableForeignKeys()` and whether it has rows.

### Types

| Type | What it holds |
|---|---|
| `TargetTable` | One declared table: `name`, `columns` (`TargetColumn[]`), `indexes`, `foreignKeys` (`TargetForeignKey[]`: `column`, `table`, `references`), `exhaustive`, `models` (class names) |
| `TargetColumn` | `name`, `sql` (the `ColumnSqlSpec` of the manifest), `nullable`, `primary` |
| `SchemaChange` | One difference: `kind`, `table`, `detail`, `destructive`, `reason?`. The kinds are `createTable`, `dropTable`, `addColumn`, `dropColumn`, `alterColumn`, `addIndex`, `dropIndex` and `unmanaged` |
| `ActionableChange`, `isActionable(change)` | Every change except `unmanaged`, which never becomes a step |
| `DiffOptions` | Options of `diffSchema`: `base`, `prune`, `dialect`, `foreignKeysEnforced`, `allowDestructive`, `diagnostics` |
| `LiveSchema` | What `introspectSchema()` returns: `columns`, `extras`, `dialect`, `foreignKeysEnforced?` |
| `LiveExtras`, `LiveTableExtras` | Per table `indexes?`, `foreignKeys?` and `hasRows?`; a missing member was not read, and without `hasRows` the table counts as having rows |
| `PlannedStep` | What `planMigration()` returns: `step`, `destructive`, `reason?`, and `undo?`, the step `down()` runs |
| `MigrationStep` | `createTable`, `alterTable`, `createIndex`, `dropIndex` or `dropTable`, with what the schema builder needs for it. Its columns are `ColumnCall`s: `method`, `args` and `chain`, each argument a `CallArg` |
| `GenerateOptions` | Options of `generateMigration`: `name`, `connection`, `allowDestructive`, `now` |

### Helpers for a tool of your own

| Function | Answers |
|---|---|
| `columnCall(column, mode, from?)` | The schema-builder call for a column; `mode` is `'create'`, `'add'` or `'modify'`. With `'modify'`, `from` is the live column, which supplies what the model does not state |
| `renderStep(step)` | The TypeScript lines of a step |
| `indexName(table, index)` | The name of an index: its own, or `uq_<table>_<columns>` / `ix_<table>_<columns>` |
| `familiesOf(nativeType, dialect)` | The families a native type can hold; `undefined` when the type or the dialect is unknown |
| `reportsNullability(dialect, family)` | `false` for a family listed in `untrustedNullability` |
| `columnSpecOf(column)` | The spec of a manifest column, inferred from its TypeScript type when it has none |
| `autoIncrementOf(column)` | Whether a column is created with auto-increment: as its spec says, else when it is an inferred integer primary key |
| `nullsNotDistinctOf(index)` | Whether an index is unique and treats `NULL`s as equal |
| `sqlMigrationSource({ header, className, connection, up, down })` | The source of a `@Migration` class that runs finished SQL statements, for DDL the change list does not cover, such as row level security. `header` is the comment on its first line |
| `statementSql(builder)` | The SQL of a builder for such a file; `InvalidOperation` when the statement keeps a bound value |
| `foldTargetTables(tables, fold, diagnostics?)` | Merges tables and columns whose names are equal under `fold`. `diffSchema` calls it for a dialect with `caseInsensitiveIdentifiers` |

### Diagnostics

| Code | Severity | Meaning |
|---|---|---|
| `MIG001` | error | Two models declare one column with different specs, or one unique index with different NULL handling |
| `MIG002` | info | A live column no model declares; left as it is |
| `MIG003` | info | An aspect was not compared (no lengths, no index or foreign-key introspection, unknown type or dialect) |
| `MIG004` | warning | An unmanaged column is `NOT NULL` without a default |
| `MIG005` | info | A declared foreign key is missing on an existing table |
| `MIG006` | error | A column change that will run rebuilds a table that a live or a created table references, and the connection enforces foreign keys (`foreignKeysEnforced: true`), so the rebuild would fail. A `DESTRUCTIVE` change counts only with `allowDestructive`. Only tables a model or `--base` maps are checked; a referencing table no model maps is not, and the driver's own `NotSupported` stops that step when it runs |
| `MIG007` | info | An expression or prefix index; not compared, never dropped |
| `MIG008` | error | An `@Index` flagged `nullsNotDistinct` on a dialect whose profile lacks `nullsNotDistinct`, or on an unknown dialect |

## Generating the migration

`generateMigration(changes, { name, connection, allowDestructive, now })` writes a `@Migration` class named `<name>_yyyy_MM_dd_HH_mm_ss` over the schema builder, so the existing runner, checksum and lock run it:

```ts
@Migration('default')
export class SchemaDiff_2026_11_03_10_20_30 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('users', (table) => {
      table.dateTime('EmailVerifiedAt');
    });
    // DESTRUCTIVE: users.Legacy was removed from the models since --base (pass --allow-destructive to run it)
    // await connection.schema().alterTable('users', (table) => {
    //   table.dropColumn('Legacy');
    // });
  }
  …
}
```

Tables are created before the tables that reference them, then columns are added, altered, indexed, and dropped. `down()` reverses created tables, added columns and added indexes. A `DESTRUCTIVE` step stays a comment unless `allowDestructive` is set. `introspectSchema(driver, tables)` reads `schema().tableInfo()`, `schema().tableIndexes()`/`tableForeignKeys()` where the driver's `tableIndexes`/`tableForeignKeys` flags are set, whether each table has rows (all of these in the connection's `Database` when it names one, so on SQLite a same-named table in `main` does not answer for an attached database), and `schema().foreignKeysEnforced()` where its `foreignKeyEnforcement` flag is set (sqlite reads `PRAGMA foreign_keys` on the connection that runs migrations). Pass that value and `allowDestructive` to `diffSchema` in its options. The value is read on the CLI's own writer connection, so it reflects `PRAGMA foreign_keys` as the driver's `connect()` leaves it (off, unless the connection sets [`ForeignKeys`](../orm-sqlite/01-connection.md#configuration)); enforcement switched on elsewhere (an app bootstrap, an earlier migration in the same run) is not seen, and the driver's `NotSupported` is then the backstop.

A `modify()` re-states the whole column, so it keeps what the spec does not state from the live column:
- the nullability of an inferred column;
- the default, verbatim when the driver reports an expression (`DEFAULT CURRENT_TIMESTAMP` stays `CURRENT_TIMESTAMP`);
- `unsigned`, when the new type is a number, and `unique`;
- the length, when the driver reports one.

An aspect the driver does not report cannot be kept, so re-stating it makes the change `DESTRUCTIVE`:
- the precision of a `decimal` (`precision not compared; re-stated as (10,2)`, or `as the driver's default` without one);
- a binary length on sqlite or mysql, or a text length on a mysql `TEXT` column (`length not compared; re-stated as 50`); sqlite stores text as `TEXT`, so its profile's `unboundedText` skips the text case;
- a live default that a value converter turned into an object, such as a `TimeSpan` (`live default not re-statable`).

Other limits of a modify:
- A `uuid` column is re-stated as `binary(16)`: the schema builder has no other uuid type outside `createTable`, so on postgres a modify re-types a native `uuid` column to `bytea`. Review such a step before running it.
- sqlite modifies a column by rebuilding the table, and refuses to do so while `PRAGMA foreign_keys` is on and another table references it; `diffSchema` reports `MIG006` (error) for it, only while the connection enforces foreign keys. To proceed, take that column change out of the models, generate the rest, and alter the table in a hand-written migration with `public transaction = false` (sqlite ignores `PRAGMA foreign_keys` inside a transaction, and a configured [`Migration.Transaction.Mode`](10-migrations.md#transaction-modes) would wrap the migration in one) that runs `PRAGMA foreign_keys = OFF` through `connection.schema().raw()` before the change and turns it back `ON` in a `finally`; `PRAGMA foreign_key_check` afterwards lists any row the change left without its parent.

## Running or printing the steps

`runStep(driver, step)` runs one planned step (`planMigration(changes)[i].step`) on a driver, as the generated `up()` would. `renderSql(changes, driver, { allowDestructive })` returns the DDL those steps compile to on the driver's dialect without writing to the database: the steps run on a copy of the driver that records each statement, answers every query with no rows, and runs a transaction body without opening a transaction. A `DESTRUCTIVE` step is left out unless `allowDestructive` is set, as one `-- DESTRUCTIVE <kind> <table>: <reason> (left out; pass --allow-destructive)` line. A step that needs the live table to compile (a sqlite column change, which rebuilds the table and reads its definition, while the recorder answers no rows) yields one `-- <kind> <table> is not compiled offline: <driver error>` line instead. Statements carry no trailing `;`. The driver must send its DDL through `executeOnDb` and open transactions through `transaction()`; `renderSql` refuses a driver without `executeOnDb` with `NotSupported`. `spinajs migrate-diff --sql` prints this list; the command is described in [Generating migrations](../orm-cli/09-generating-migrations.md).

## Related

- [Generating migrations](../orm-cli/09-generating-migrations.md): the `spinajs migrate-diff` command.
- [Migrations](10-migrations.md): write and run the migration.
- [Models](02-models.md#column-sql-specs-indexes-and-partial-models): declare column types and indexes for the comparison.
