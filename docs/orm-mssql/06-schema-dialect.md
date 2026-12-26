# Schema dialect

What the schema builder (`driver.schema()`, migrations) produces on SQL Server: tables, columns, table and column changes, indexes, databases, views and existence checks. The driver replaces the table, column, alter-table, alter-column, default value, database, view and existence compilers; column types it does not map still use the shared MySQL spelling, so pick types that are valid T-SQL or replace the column compiler.

## How it works

`driver.schema().createTable('orders', (table) => { ... })` compiles like this:

1. `TableQueryBuilder.toDB()` resolves `TableQueryCompiler`: `MsSqlTableQueryCompiler`.
2. `_table()` writes `CREATE TABLE <name>` through `MsSqlTableAliasCompiler`, so the name gets the `[database].[schema].` prefix; see [Query dialect](05-query-dialect.md). With `ifExists()` it writes `IF OBJECT_ID(N'<name>', N'U') IS NULL CREATE TABLE <name>`. `temporary()` throws `NotSupported`: a SQL Server temporary table is one whose name starts with `#`.
3. `_columns()` compiles each column with `ColumnQueryCompiler` (`MsSqlColumnQueryCompiler`) and appends ` PRIMARY KEY` to primary key columns. A `unique()` column carries an inline `UNIQUE`.
4. `_foreignKeys()` compiles each foreign key with the shared `ForeignKeyQueryCompiler`.
5. The result is one statement: `CREATE TABLE [dbo].[orders] (<columns>,<foreign keys>)`.

`MsSqlColumnQueryCompiler` is `SqlColumnQueryCompiler` with the T-SQL spelling of `autoIncrement()` (`IDENTITY(1,1)`), `boolean`, `json`, `enum`, `set`, `text` and its variants, `unsigned()`, `charset()`, `comment()`, `collation()` and `exact()`, listed below. `text`, `tinytext`, `mediumtext` and `longtext` write `NVARCHAR(MAX)` because `TEXT` is deprecated and cannot be compared with `=`. SQL Server has no JSON type, so `supportedFeatures().nativeJson` is `false`.

### Column types

What each `TableQueryBuilder` method writes, and whether SQL Server accepts it:

| Method | Writes | Valid T-SQL |
| --- | --- | --- |
| `int`, `smallint`, `tinyint`, `bigint` | `INT`, `SMALLINT`, `TINYINT`, `BIGINT` | yes |
| `bit` | `BIT` | yes |
| `float`, `decimal`, `double` (`name, precision = 8, scale = 2`) | `FLOAT(8,2)`, `DECIMAL(8,2)`, `DOUBLE(8,2)` | `DECIMAL` only |
| `string(name, length = 255)` | `NVARCHAR(255)`; `NVARCHAR(MAX)` for a length above 4000 | yes; a `MAX` column cannot be a key or in an index |
| `text`, `tinytext`, `mediumtext`, `longtext` | `NVARCHAR(MAX)` | yes |
| `date`, `time` | `DATE`, `TIME` | yes |
| `dateTime`, `timestamp` | `DATETIMEOFFSET(3)` | yes |
| `binary(name, size)`, `uuid` | `BINARY(size)`, `BINARY(16)` | yes |
| `boolean` | `BIT` | yes |
| `json` | `NVARCHAR(MAX)` | yes |
| `enum`, `set` | `NVARCHAR(255)`; the allowed values are not enforced | yes |
| `mediumint`, `tinyblob`, `mediumblob`, `longblob` | same name | no |

| Modifier | Writes | Valid T-SQL |
| --- | --- | --- |
| `notNull()` | `NOT NULL` | yes |
| `autoIncrement()` | `IDENTITY(1,1)` | yes |
| `primaryKey()` | ` PRIMARY KEY` (added by the table compiler) | yes |
| `unique()` | `UNIQUE` on the column | yes |
| `unsigned()`, `comment()` | nothing: T-SQL has neither | yes |
| `charset()` | throws `NotSupported('mssql has no CHARACTER SET for a column, use collation() instead')` | |
| `collation(name)` | `COLLATE name`, unquoted; a name outside `[A-Za-z0-9_]` throws `InvalidArgument` | yes |
| `exact()` | `COLLATE Latin1_General_100_BIN2`, unless `collation()` names one | yes; compares byte for byte. `=` still ignores trailing spaces: compare with `SqlExpressions.equalsExactly()` where they matter |
| `default().value(v)` | `DEFAULT 'v'` for a string, `DEFAULT v` for a number. For a `boolean` or `bit` column pass `0` or `1`; `value()` takes no boolean | yes |
| `default().date()`, `default().dateTime()` | `DEFAULT CAST(SYSUTCDATETIME() AS DATE)` (the UTC date), `DEFAULT SYSDATETIMEOFFSET()` | yes |
| `default().raw(query)` | `DEFAULT <query>` | as written |

### Other schema statements

| Builder call | Class | T-SQL |
| --- | --- | --- |
| `schema().tableExists(name, database?)` | `MsSqlTableExistsCompiler` | Without `database`, or with the connection's own `Database`: `SELECT TOP(1) * FROM INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=? [AND TABLE_CATALOG=?] [AND TABLE_SCHEMA=?] ORDER BY TABLE_NAME` (the schema filter only with `Options.Schema`, in every form). With another database of the server: `IF DB_ID(?) IS NOT NULL SELECT TOP(1) * FROM [<database>].INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=? ORDER BY TABLE_NAME ELSE SELECT TOP(0) NULL AS TABLE_NAME`, one statement; a database that does not exist answers `false`, one the login cannot open raises the server's error, and a name with a backtick is refused with `InvalidArgument`. `true` when a row comes back |
| `driver.Transactions.lockTableShared(name)`, inside a transaction | `MsSqlTransactions` | `SELECT COUNT(*) FROM [name] WITH (TABLOCK, HOLDLOCK)` |
| `driver.index()...` | `MsSqlIndexQueryCompiler` | `CREATE [UNIQUE] INDEX [name] ON [schema].[table] ([cols]);`, `[schema].` only with `Options.Schema`, so the index is on the table the queries read |
| `driver.index().name(n).table(t).drop()` | `MsSqlIndexQueryCompiler` | `DROP INDEX [n] ON [schema].[t]`, `[schema].` only with `Options.Schema` |
| `schema().dropTable(name).ifExists()` | shared `SqlDropTableQueryCompiler` | `DROP TABLE IF EXISTS <table>` |
| `driver.truncate(name)` | `SqlTruncateTableQueryCompiler` (registered explicitly) | `TRUNCATE TABLE <table>` |
| `schema().createDatabase(name)` | `MsSqlCreateDatabaseQueryCompiler` | `CREATE DATABASE [name]` |
| ... `.collation(c)` | | `CREATE DATABASE [name] COLLATE c` |
| ... `.ifNotExists()` | | `IF DB_ID('name') IS NULL EXEC('CREATE DATABASE [name]')` |
| ... `.charset(c)` | | throws `NotSupported('mssql has no CHARACTER SET for a database, use collation() instead')` |
| `schema().dropDatabase(name).ifExists()` | `MsSqlDropDatabaseQueryCompiler` | `DROP DATABASE IF EXISTS [name]` |
| `schema().createView(name, v => v.as(...))` | `MsSqlCreateViewCompiler` | `CREATE VIEW [name] AS ...`, bindings inlined with `MsSqlLiteralQuoter` |
| ... `.orReplace()` | | `CREATE OR ALTER VIEW` |
| ... `.columns([...])`, `.checkOption()` | | `([a],[b])`, `WITH CHECK OPTION` |
| ... `.ifNotExists()`, `.temporary()`, `.algorithm()`, `.security()`, `.checkOption('CASCADED' \| 'LOCAL')`, a `database()` prefix | | throw `MethodNotImplemented` |
| `schema().dropView(name).ifExists()` | shared `SqlDropViewQueryCompiler` | `DROP VIEW IF EXISTS [name]` |
| `schema().createEvent()`, `dropEvent()` | `UnsupportedEventQueryCompiler`, `UnsupportedDropEventQueryCompiler` | throw `MethodNotImplemented('<Driver> has no native scheduled events')`, `<Driver>` being the connection's driver string |
| `schema().cloneTable()` | `MsSqlTableCloneQueryCompiler` | throws `MethodNotImplemented('table clone is not supported on mssql')`, shallow or deep: T-SQL has no `CREATE TABLE ... LIKE`, and `SELECT ... INTO` would drop keys, constraints and defaults |

`tableIndexes()` reads `sys.indexes` (heaps and included columns left out) and `tableForeignKeys()` reads `sys.foreign_keys`, both in `Options.Schema` (default `dbo`). The `schema` argument is the database, as `tableInfo()` reads it: without it, or with the connection's own `Database`, they read the connection's database; with another database of the server they read its views (`[<database>].sys.indexes`, ...); a database that does not exist gives `[]`.

`driver.schema().schemaExists(schema)` looks the schema up in `sys.schemas` of the connection's database (`MsSqlSchemaExistsCompiler`). `tablesIn(schema?)` reads the user tables and views of the schema from `sys.objects` (types `U` and `V`, objects SQL Server ships left out, `MsSqlTablesInCompiler`); without a schema it reads `SCHEMA_NAME()`, the default schema of the connection's database user (not `Options.Schema`).

### Altering tables

`schema().alterTable(name, t => ...)` compiles with `MsSqlAlterTableQueryCompiler` and `MsSqlAlterColumnQueryCompiler`, one statement per change, in this order:

| Alteration | T-SQL | Notes |
| --- | --- | --- |
| `t.dropColumn(c)` | `ALTER TABLE <table> DROP COLUMN [c]` | |
| `t.string(c, 64).notNull()` (add) | `ALTER TABLE <table> ADD [c] NVARCHAR(64) NOT NULL [PRIMARY KEY]` | `.after(col)` throws `NotSupported`: SQL Server always appends. |
| `t.string(c, 64).modify()` | `ALTER TABLE <table> ALTER COLUMN [c] NVARCHAR(64) NULL`; `NOT NULL` when `notNull()` | Type, collation and nullability only. `default()`, `autoIncrement()`, `primaryKey()` or `unique()` in a modify throw `NotSupported`: they are constraints of their own. |
| `t.string(old).rename(new)` | `EXEC sp_rename N'[schema].[table].[old]', N'new', N'COLUMN'` | |
| `t.rename(new)` | `EXEC sp_rename N'[schema].[table]', N'new'` | Written last, so the statements before it find the table under its current name. |

## Services and extension points

All in the driver's child container, registered by `MsSqlOrmDriver.resolve()`. Of the MSSQL classes only `MsSqlTableKeyOperations` and `MsSqlCatalogReader` are exported; for the others extend the shared class from `@spinajs/orm-sql` or implement the abstract token from `@spinajs/orm`.

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Column definition | `ColumnQueryCompiler`, new instance | `MsSqlColumnQueryCompiler` | `SqlColumnQueryCompiler` | Extend `SqlColumnQueryCompiler`; reassign entries of `this._statementsMappings` in the constructor, and override `charsetName()` / `collationName()` to change the character set and collation clauses. |
| `CREATE TABLE` | `TableQueryCompiler`, new instance | `MsSqlTableQueryCompiler` | `SqlTableQueryCompiler` (MySQL spelling) | Extend `SqlTableQueryCompiler`; override `compile()`, `_table()`, `_columns()` or `_foreignKeys()`. |
| Column defaults | `DefaultValueBuilder`, new instance | `MsSqlDefaultValueBuilder` | `SqlDefaultValueBuilder` (`@spinajs/orm-sql`, `CURRENT_DATE()` is not T-SQL) | Extend `SqlDefaultValueBuilder`, decorate `@NewInstance()`, register `.as(DefaultValueBuilder)`. |
| Table existence | `TableExistsCompiler`, new instance | `MsSqlTableExistsCompiler` | | Implement `TableExistsCompiler.compile()`; return a query that yields a row when the table exists. |
| Databases | `CreateDatabaseCompiler`, `DropDatabaseCompiler`, new instance | `MsSqlCreateDatabaseQueryCompiler`, `MsSqlDropDatabaseQueryCompiler` | `SqlCreateDatabaseQueryCompiler`, `SqlDropDatabaseQueryCompiler` (MySQL spelling) | Extend the abstract token, implement `compile()`. |
| Views | `CreateViewCompiler`, new instance | `MsSqlCreateViewCompiler` | `SqlCreateViewQueryCompiler` | Extend `SqlCreateViewQueryCompiler`; override the hooks (`_replace()`, `_name()`, `_checkOption()`, ...). See [View compiler hooks](../orm-sql/06-view-compiler-hooks.md). |
| Truncate | `TruncateTableQueryCompiler` | `SqlTruncateTableQueryCompiler` | | Register your own `.as(TruncateTableQueryCompiler)`. |
| Scheduled events | `EventQueryCompiler`, `DropEventQueryCompiler` | `UnsupportedEventQueryCompiler`, `UnsupportedDropEventQueryCompiler` | | Implement with SQL Server Agent jobs, and override `supportedFeatures()` to return `events: true`. |
| Table changes | `AlterTableQueryCompiler`, new instance | `MsSqlAlterTableQueryCompiler` | `SqlAlterTableQueryCompiler` (`RENAME TO`) | Extend `SqlAlterTableQueryCompiler`; override `compile()`. The MSSQL class writes `DROP COLUMN`, both `sp_rename` calls and the `ALTER TABLE` prefix for each column change. |
| Column changes | `AlterColumnQueryCompiler`, new instance | `MsSqlAlterColumnQueryCompiler` | `SqlAlterColumnQueryCompiler` (`MODIFY`, `RENAME COLUMN`, `AFTER`) | Extend `SqlAlterColumnQueryCompiler`; override `_add()` or `_modify()`. Its `_rename()` throws: the table compiler writes column renames. |
| Table cloning | `TableCloneQueryCompiler` | `MsSqlTableCloneQueryCompiler` (throws `MethodNotImplemented`) | the shared `Sql*` class writes MySQL syntax | Implement the token in T-SQL and register it in its place. |
| Unique keys | `TableKeyOperations`, new instance, resolved with `[driver]` by `alterTable()` with a `dropUnique()` | `MsSqlTableKeyOperations` (exported): `ALTER TABLE ... DROP CONSTRAINT` for a unique constraint, `DROP INDEX ... ON` otherwise, filtered indexes left; the table is looked up and dropped in `tableSchemaName()` (`Options.Schema`, else dbo) | | Extend `MsSqlTableKeyOperations`, register `.as(TableKeyOperations)`. See [Drop a unique key the database named](../orm/09-schema-builder.md#drop-a-unique-key-the-database-named). |

### Column definition: custom implementation

Write `string()` columns as `VARCHAR`, as 3.x did: one byte per character, limited to the code page of the collation. A foreign key needs it when it points at a `VARCHAR` column of an older table. The MSSQL compiler is not exported, so this one extends the shared compiler and restates every T-SQL mapping; one left out falls back to the MySQL spelling:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { ColumnQueryBuilder, ColumnQueryCompiler } from '@spinajs/orm';
import { assertCharsetName, SqlColumnQueryCompiler } from '@spinajs/orm-sql';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

@NewInstance()
export class TsqlColumnQueryCompiler extends SqlColumnQueryCompiler {
  constructor(builder: ColumnQueryBuilder) {
    super(builder);

    this._statementsMappings.autoincrement = () => 'IDENTITY(1,1)';
    this._statementsMappings.string = (column: ColumnQueryBuilder) => `VARCHAR(${column.Args[0] ?? 255})`;
    for (const type of ['text', 'tinytext', 'mediumtext', 'longtext', 'json'] as const) {
      this._statementsMappings[type] = () => 'NVARCHAR(MAX)';
    }
    this._statementsMappings.enum = () => 'NVARCHAR(255)';
    this._statementsMappings.set = () => 'NVARCHAR(255)';
    this._statementsMappings.boolean = () => 'BIT';
    // TIMESTAMP is a row version in T-SQL, not a point in time
    this._statementsMappings.dateTime = () => 'DATETIMEOFFSET(3)';
    this._statementsMappings.timestamp = () => 'DATETIMEOFFSET(3)';
    this._statementsMappings.collation = (name: string) => `COLLATE ${assertCharsetName(name, 'collation')}`;
    // T-SQL has no column comments; an empty entry is dropped from the definition
    this._statementsMappings.comment = () => '';
    this._statementsMappings.unsigned = () => '';
  }

  // T-SQL has no column character set: skip charset()
  protected charsetName(): string {
    return '';
  }

  protected collationName(): string {
    return this.builder.Collation || (this.builder.Exact ? 'Latin1_General_100_BIN2' : '');
  }
}

@Injectable('orm-driver-mssql-varchar')
@NewInstance()
export class VarcharMsSqlDriver extends MsSqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(TsqlColumnQueryCompiler).as(ColumnQueryCompiler);
  }
}
```

### Column defaults: custom implementation

`MsSqlDefaultValueBuilder` already writes `CAST(SYSUTCDATETIME() AS DATE)` for `date()` and `SYSDATETIMEOFFSET()` for `dateTime()`. Register your own to change a default; `SqlColumnQueryCompiler` turns its `Value` into `DEFAULT '...'` or `DEFAULT n`, and its `Query` into `DEFAULT <sql>`. This one takes `date()` from the server's local clock instead of UTC, so near midnight it is a day off the date the other dialects write:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { DefaultValueBuilder, RawQuery } from '@spinajs/orm';
import { SqlDefaultValueBuilder } from '@spinajs/orm-sql';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

@NewInstance()
export class TsqlDefaultValueBuilder<T> extends SqlDefaultValueBuilder<T> {
  public date(): T {
    this.Query = RawQuery.create('CAST(GETDATE() AS DATE)');
    return this.Owner;
  }
}

@Injectable('orm-driver-mssql-defaults')
@NewInstance()
export class DefaultsMsSqlDriver extends MsSqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(TsqlDefaultValueBuilder).as(DefaultValueBuilder);
  }
}
```

Then `table.date('Day').default().date()` writes `[Day] DATE DEFAULT CAST(GETDATE() AS DATE)`.

## Important behaviour

- **`cloneTable()` is refused** with `MethodNotImplemented` when it compiles, so MySQL syntax is never sent to SQL Server. `withRecursive()` compiles to the T-SQL form ([Query dialect](05-query-dialect.md#recursive-queries)).
- **`ALTER COLUMN` changes only type, collation and nullability.** Restate `notNull()`, or the column becomes nullable. SQL Server keeps defaults, identity and keys as constraints, and refuses to alter a column a `PRIMARY KEY` depends on; drop and re-create the constraint with raw statements. Dropping a column that has a default needs its default constraint dropped first.
- **The `sp_rename` arguments are literals.** The new name is not bracketed, because brackets in it would become part of the name; a `database()` prefix calls `[database].sys.sp_rename`.
- **`temporary()` on `createTable` throws** `NotSupported`. Create the table with a `#` name through a `RawQuery` instead.
- **`string()` is `NVARCHAR`, two bytes per character.** A clustered key holds 900 bytes (450 characters) and another index 1700 (850); a longer value is refused when it is written. 3.x wrote `VARCHAR`: such a column stays as it is until a migration calls `modify()` on it, and characters it already stored as `?` are lost. SQL Server refuses a foreign key between a `VARCHAR` and an `NVARCHAR` column, so change the old column first. `ALTER COLUMN` also refuses to change the type of a column that has an index: drop the index, change the column, create the index again.
- **`enum` and `set` columns do not enforce their values.** They are plain `NVARCHAR(255)` columns.
- **`tableExists()` looks in `Options.Schema` when it is set.** It adds ` AND TABLE_SCHEMA=?`, as `tableInfo()` does, so it answers for the table the ORM's queries name (`[app].[t]`). Without a schema (or with an empty one) a table of that name in any schema of the database counts as existing.
- **`CREATE DATABASE` is guarded with `EXEC`** because it must be alone in its batch; the name is escaped by doubling `'`.
- **A recursive select is refused as a view body** with `NotSupported`: the view could not carry `OPTION (MAXRECURSION 1000)` and would fail on a tree deeper than the server's default of 100 levels. See [Recursive queries](05-query-dialect.md#recursive-queries).
- **A view body's bindings are inlined** with `MsSqlLiteralQuoter`: strings as `N'...'`, booleans as `1` / `0`. A string containing a backtick throws `InvalidArgument`.
- **DDL is transactional.** `CREATE TABLE` and `ALTER TABLE` roll back with the transaction, so `MigrationTransactionMode.PerMigration` is atomic; see [Transactions](03-transactions.md).

## Best practices

- In migrations for MSSQL, use `int`, `bigint`, `bit`, `boolean`, `decimal`, `string`, `text`, `json`, `date`, `dateTime` and `binary`; or register `TsqlColumnQueryCompiler`.
- Declare unique columns with `unique()` only; avoid a separate `driver.index().unique()` on the same column.
- Use `orReplace()` for views you redeploy: it becomes `CREATE OR ALTER VIEW`.

## Patterns and antipatterns

```ts
// Don't: MEDIUMINT and DOUBLE are not T-SQL types
table.mediumint('Views');
table.double('Ratio');

// Do
table.int('Views');
table.decimal('Ratio', 10, 4);
```

## Examples

### Create the catalogue tables in a migration

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('mssql')
export class Catalogue_2024_05_01_10_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('products', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Sku', 32).notNull().unique();
      table.string('Name', 200).notNull();
      table.decimal('Price', 10, 2).notNull();
      table.bit('Active').notNull();
      table.dateTime('CreatedAt').notNull();
    });

    await connection.schema().createView('active_products', (view) => view.orReplace().as((select) => select.from('products').where('Active', true)));
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropView('active_products').ifExists();
    await connection.schema().dropTable('products').ifExists();
  }
}
```

### Create a tenant database with a UTF-8 collation

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function createTenantDatabase(tenant: string): Promise<void> {
  const driver = DI.get(Orm)!.Connections.get('mssql')!;
  await driver.schema().createDatabase(`tenant_${tenant}`, (db) => db.ifNotExists().collation('Latin1_General_100_CI_AS_SC_UTF8'));
}
```

## Related

- [Schema builder](../orm/09-schema-builder.md): every schema builder method.
- [Migrations](../orm/10-migrations.md): `@Migration`, `OrmMigration`, transaction modes.
- [Query compilers](../orm-sql/02-query-compilers.md): `SqlColumnQueryCompiler._statementsMappings` and the other shared compilers.
- [Value converters and default values](../orm-sql/05-value-converters-and-defaults.md): `SqlDefaultValueBuilder`.
- [View compiler hooks](../orm-sql/06-view-compiler-hooks.md): the hooks `MsSqlCreateViewCompiler` overrides.
