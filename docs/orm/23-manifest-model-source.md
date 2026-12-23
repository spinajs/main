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

A column property the decorators set (`@Ignore`, `@Uuid`, a converter) wins over the manifest. A model whose table is missing keeps the manifest's columns, so its writes are right once the table appears.

`db.Models.Source` (type `ModelColumnSource`) is a typed configuration path: apps that keep generated declarations get it from `spinajs generate:config-types`, and `config.get('db.Models.Source')` is typed `'database' | 'manifest'`.

## What changes for model JSON schemas

Column types in `Schema`/`ResponseSchema` (what `orm-http` validates request bodies with and `http-swagger` publishes) do not change: a manifest column is named by its `ColumnType` (`int`, `string`, `dateTime`, …), so `Id: number` is still `{ type: 'integer' }`. **`required` does change:** it follows the TypeScript optionality of the field (`Name!: string` is required, `Nickname?: string` is not) instead of the table's `NOT NULL` flags. That is the point of the models being the source of truth, and it is the cost of the opt-in: a column declared `!:` that the table allows to be `NULL` becomes required in request validation. Review the `?:` marks of the models you opt in.

`maxLength` comes from `@Column({ length })` and is absent without it. `description` is absent: the manifest has no column comments.

## What changes for writes

`Nullable` comes from the TypeScript optionality, and `DefaultValue` only from `@Column({ default })`. So the write-time `NOT NULL` check and the defaults of a new instance follow the model, not the table. `@UpdatedAt`, `@SoftDelete` and `@Archived` columns are nullable whatever their type, because the ORM fills them only on an update, a soft delete or an archive.

Take a table column `Rank INT NOT NULL DEFAULT 0` and a field `Rank: number` without `@Column({ default: 0 })`. `Account.create({ Name })` throws `Field Rank cannot be null` under `'manifest'`; under `'database'` the default of the table applies. The boot warns about every such column (drift kind `nullability`, below).

An untargeted `onDuplicate()` conflicts on the columns flagged `Unique`, or on the primary key when none is flagged. Under `'manifest'` these columns are flagged:

- a column with `@Column({ unique: true })` and the column of a single-column unique `@Index`;
- a primary key column, as the dialect profile's `uniquePrimaryKey` says: `all` (the default), `none` on mssql, `indexed` on sqlite, where only a lone key that is not an `INTEGER PRIMARY KEY` counts.

A column of a composite unique `@Index` is not flagged. The conflict target is then the same under both sources, except for a composite on mysql and postgres: there `tableInfo()` flags each of its columns.

Every column of a unique constraint also names its constraints in `UniqueConstraints`. So a model upsert targets a composite `@Index(['TenantId', 'Code'], { unique: true })` as a whole, and `getOrNew()` looks a row up by the composite's columns too. A unique `@Index` with `nullsNotDistinct: true` is named in `NullsNotDistinct` as well, on a dialect that supports it (PostgreSQL 15+, PGlite): a row with `NULL` in one of its columns still targets it.

A column default the model declares as raw SQL (`@Column({ default: { raw: 'CURRENT_TIMESTAMP' } })`) is left to the database on insert, as a default `tableInfo()` reads as an expression is.

## Drift

Only the columns a model declares are checked:

- A declared column missing from its table fails the boot under `db.StrictTableCheck` (`Column drift (db.StrictTableCheck): column Nickname of model Account is missing from table accounts on connection default. …`) and is a warning otherwise. The check runs after the boot check of the migrations, like the missing-table check, and a migration tool's boot (`resolveMigrationTool()`) skips it; `migrateTestDatabase()` makes it once the migrations ran. `reloadTableInfo({ strict: true })` fails on it too.
- A declared column whose live type belongs to another family (a `boolean` stored as `int4`) is a warning.
- A column the model requires (no `?`, no `@Column({ default })`) that the table allows to be `NULL` or fills with a default is a warning (`nullability`): writes without a value fail where the table would have accepted them. Columns every new instance gets a value for (`@Uuid`, `@CreatedAt`) are not reported, and `@UpdatedAt`, `@SoftDelete` and `@Archived` columns are nullable in the manifest.
- A `@Primary() @Uuid()` key, which the ORM leaves to the database, whose column has no default is a warning (`key`): an insert that leaves the key out fails (SQLite stores no key, MySQL in strict mode refuses the row). Give the column a default (`gen_random_uuid()`, `UUID_TO_BIN(UUID())`, `NEWID()`, `randomblob(16)`), or let the application generate the key with `@Primary({ generated: 'uuid' })`. A key a `BEFORE INSERT` trigger fills (the usual pattern on MySQL before 8.0.13) is reported too, on every boot: the catalog shows no default for it.

Column names are compared ignoring case on drivers whose dialect profile sets `caseInsensitiveIdentifiers` (sqlite, mysql, mssql). Families are compared only for native types the driver's profile lists in `nativeTypes`.

`Orm.ColumnDrift` lists what the last reads found, as `IColumnDrift[]`:

| Field | Meaning |
| --- | --- |
| `model`, `table`, `connection`, `column` | Where the drift is. |
| `kind` | `'missing'`, `'family'`, `'nullability'` or `'key'`, in the order of the list above. |
| `message` | The text of the warning. |
 `reloadTableInfo({ models })` (what `migrate()` calls for the tables it touched) warns only the drift of the models it read.

A column the table has and no model declares is normal (a partial model). `select *` still puts its value on the instance, without a converter, and `save()` never writes it.

## Converters

A column's converter is looked up by its `@Column({ nativeType })`, else by the `ColumnType` name of its family, instead of by the type name the database reports. Default converters exist for `boolean`, `time`, `datetime` and `date` (the last two are registered when the manifest source is active); `json`, `uuid`, `binary`, `decimal`, `float`, `enum`, `text` and `integer` have none. Converters that decorators set (`@DateTime`, `@CreatedAt`, `@Json`, `@Uuid`, …) apply under both sources.

## Functions for tooling

| Function | Returns |
| --- | --- |
| `manifestModelEntry(manifest, className, tableName)` | The one manifest model with that class and table name. Throws `ManifestMissing` when there is none or more than one. |
| `manifestColumns(entry, dialect?)` | The model's `IColumnDescriptor[]` built from the manifest alone. `dialect` is a `SqlDialectProfile`. |
| `columnDrift(entry, live, dialect, connection, filled?, databaseKeys?)` | The `IColumnDrift[]` between a manifest model and the columns `tableInfo()` returned. `filled` names the columns the ORM fills on every new instance, `databaseKeys` the keys the database generates. |

## Related

- [Connections](./01-connections.md): `db.Models.Source` and `db.StrictTableCheck` among the other configuration keys.
- [Models](./02-models.md): `@Column()`, `@Index()` and partial models.
- [JSON schema](./11-json-schema.md): how the column types become a schema.
- [Schema diff](./19-schema-diff.md): bring the table in line with the models.
