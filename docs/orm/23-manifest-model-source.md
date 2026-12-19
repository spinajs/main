# Model columns from the manifest

By default the ORM reads each model's table with `driver.schema().tableInfo()` at boot and merges what it finds into the model's columns: types, nullability, defaults, and columns only the database has. An app that boots from a required manifest can take the columns from `app.manifest.json` instead:

```ts
export default {
  system: { manifest: { mode: 'prefer' } },
  db: { Models: { Source: 'manifest' } },
};
```

```sh
SPINAJS_MANIFEST_MODE=require node lib/index.js
```

The config file says `prefer` and the start command switches to `require`: `spinajs build` loads the app's configuration too, and under `require` it stops with `ManifestMissing` before it has written the manifest.

| `db.Models.Source` | Columns come from | `tableInfo()` is used for |
|---|---|---|
| `'database'` (default) | the decorators merged with `tableInfo()` | the merge |
| `'manifest'`, in `require` mode | the decorators merged with the manifest's model columns | drift checks only |

With `'manifest'` in any other manifest mode the ORM warns once and keeps reading the database. A model the manifest does not list (a stale manifest) is warned about and keeps the database merge; rebuild the manifest with `spinajs build`. So is a model whose class and table name more than one manifest model has (an app subclass of a package model with the same name): the registered class does not say which entry it is.

`db.Models.Source` is a typed configuration path: apps that keep generated declarations get it from `spinajs generate:config-types`, and `config.get('db.Models.Source')` is typed `'database' | 'manifest'`.

## What changes for model JSON schemas

Column types in `Schema`/`ResponseSchema` (what `orm-http` validates request bodies with and `http-swagger` publishes) do not change: a manifest column is named by its `ColumnType` (`int`, `string`, `dateTime`, …), so `Id: number` is still `{ type: 'integer' }`. **`required` does change:** it follows the TypeScript optionality of the field (`Name!: string` is required, `Nickname?: string` is not) instead of the table's `NOT NULL` flags. That is the point of the models being the source of truth, and it is the cost of the opt-in: a column declared `!:` that the table allows to be `NULL` becomes required in request validation. Review the `?:` marks of the models you opt in.

**Writes change too.** `Nullable` comes from the TypeScript optionality (except for `@UpdatedAt`, `@SoftDelete` and `@Archived` columns, which the ORM fills only on an update, a soft delete or an archive: the compiler records them nullable whatever their type) and `DefaultValue` only from `@Column({ default })`, so the write-time `NOT NULL` check and the defaults a new instance gets follow the model, not the table. With a table column `Rank INT NOT NULL DEFAULT 0` and a model field `Rank: number` without `@Column({ default: 0 })`, `Account.create({ Name })` throws `Field Rank cannot be null` under `'manifest'`, where `'database'` took the default from the table. The boot warns about every such column (drift kind `nullability`, below).

An untargeted `onDuplicate()` conflicts on the columns flagged `Unique`, or on the primary key when none is flagged: a column with `@Column({ unique: true })`, the column of a single-column unique `@Index`, and a primary key column as `schema().tableInfo()` would flag it, which its dialect profile states in `uniquePrimaryKey`. The profile mirrors what the driver reports, not what the database enforces: `all` by default; `none` on mssql, whose `tableInfo()` reads `Unique` from UNIQUE constraints only, though the key is unique in the database; `indexed` on sqlite, where a lone `INTEGER PRIMARY KEY` is the rowid and has no index, and a composite key's index covers no column alone. A column of a composite unique `@Index` is not flagged `Unique`: alone it matches no constraint, and named together with the other `Unique` columns it matches none on sqlite or mssql. So the conflict target is the same under both sources, except for a composite on mysql and postgres: mysql's `tableInfo()` flags every column of a unique index and postgres's every column of a `UNIQUE` constraint, so there the database source names the composite's columns too.

Every column of a unique constraint names its constraints in `UniqueConstraints`, each named as `migrate-diff` names the indexes it creates (the name only groups the columns of one constraint). So a model upsert targets a composite `@Index(['TenantId', 'Code'], { unique: true })` as a whole, as it does with the PostgreSQL `tableInfo()`, and `getOrNew()` looks a row up by the composite's columns too. A unique `@Index` with `nullsNotDistinct: true` is also named in `NullsNotDistinct`, so a row with `NULL` in one of its columns still targets it (PostgreSQL 15+); only on a dialect whose profile states `nullsNotDistinct` (postgres, PGlite), since only such a dialect can target that index with a `NULL` member.

A column default the model declares as raw SQL (`@Column({ default: { raw: 'CURRENT_TIMESTAMP' } })`) is left to the database on insert, as a default `tableInfo()` reads as an expression is.

## Drift

Only the columns a model declares are checked:

- A declared column missing from its table fails the boot under `db.StrictTableCheck` (`Column drift (db.StrictTableCheck): column Nickname of model Account is missing from table accounts on connection default. …`) and is a warning otherwise. The check runs after the boot check of the migrations, like the missing-table check, and a migration tool's boot (`resolveMigrationTool()`) skips it; `migrateTestDatabase()` makes it once the migrations ran. `reloadTableInfo({ strict: true })` fails on it too.
- A declared column whose live type belongs to another family (a `boolean` stored as `int4`) is a warning.
- A column the model requires (no `?`, no `@Column({ default })`) that the table allows to be `NULL` or fills with a default is a warning (`nullability`): writes without a value fail where the table would have accepted them. Columns every new instance gets a value for (`@Uuid`, `@CreatedAt`) are not reported, and `@UpdatedAt`, `@SoftDelete` and `@Archived` columns are nullable in the manifest.
- A `@Primary() @Uuid()` key, which the ORM leaves to the database, whose column has no default is a warning (`key`): an insert that leaves the key out fails (SQLite stores no key, MySQL in strict mode refuses the row). Give the column a default (`gen_random_uuid()`, `UUID_TO_BIN(UUID())`, `NEWID()`, `randomblob(16)`), or let the application generate the key with `@Primary({ generated: 'uuid' })`. A key a `BEFORE INSERT` trigger fills (the usual pattern on MySQL before 8.0.13) is reported too, on every boot: the catalog shows no default for it.

Column names are compared ignoring case on drivers whose dialect profile sets `caseInsensitiveIdentifiers` (sqlite, mysql, mssql). Families are compared only for native types the driver's profile lists in `nativeTypes`.

`Orm.ColumnDrift` lists what the last reads found. `reloadTableInfo({ models })` (what `migrate()` calls for the tables it touched) warns only the drift of the models it read.

A column the table has and no model declares is normal (a partial model). `select *` still puts its value on the instance, without a converter, and `save()` never writes it.

## Converters

A column's converter is looked up by its `@Column({ nativeType })`, else by the `ColumnType` name of its family, instead of by the type name the database reports. Default converters exist for `boolean`, `time`, `datetime` and `date` (the last two are registered when the manifest source is active); `json`, `uuid`, `binary`, `decimal`, `float`, `enum`, `text` and `integer` have none, as today. Converters that decorators set (`@DateTime`, `@CreatedAt`, `@Json`, `@Uuid`, …) apply as before.

In 5.0, `'manifest'` becomes the default in `require` mode and the database merge is removed.
