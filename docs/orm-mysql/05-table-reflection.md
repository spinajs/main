# Table reflection

`driver.schema().tableInfo()` reads a table's columns from `INFORMATION_SCHEMA` through the connection's `MySqlCatalogReader`, so models get their column list, primary key, defaults and JSON schemas from the live database. `MySqlTableExistsCompiler` answers "does this table exist" for migrations and `createTableIfAbsent`. `parseColumnDefault()` and `ResponseSchemaTypes` keep the reflected types honest.

## How it works

### `schema().tableInfo(name, schema?)`

`Orm` calls it for every model at boot (`reloadTableInfo()`, with `Options.Database`), and the migration service calls it on its tracking table.

1. **Schema.** `schema ?? Options.Database`. Neither set: throws `OrmException("Cannot read table info for '<name>': no schema/database configured ...")`.
2. **Columns.** `SELECT * FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME=? AND TABLE_SCHEMA=? ORDER BY ORDINAL_POSITION`. The `ORDER BY` keeps the table's own column order.
3. **Existence.** `` SHOW FULL TABLES FROM `<schema>` WHERE `Tables_in_<schema>`=? ``. No row: returns `null`, as every driver does for a missing table.
4. **No columns.** Returns `null`.
5. **Indexes.** For a base table, `` SHOW INDEXES FROM `<name>` FROM `<schema>` ``. A view has no indexes; this step is skipped.
6. **Map.** Each column becomes an `IColumnDescriptor`:

| Field | Value |
| --- | --- |
| `Name` | `COLUMN_NAME` |
| `Type`, `NativeType` | `DATA_TYPE`, eg. `int`, `varchar`, `tinyint` (not the full `int(10) unsigned` form) |
| `Nullable` | `IS_NULLABLE === 'YES'` |
| `DefaultValue` | `parseColumnDefault(COLUMN_DEFAULT, DATA_TYPE, EXTRA)` |
| `PrimaryKey` | the column is in the `PRIMARY` index |
| `Unique` | the column is in any index with `Non_unique = 0`, including `PRIMARY` and multi-column unique indexes |
| `AutoIncrement` | `EXTRA` contains `auto_increment` |
| `Schema` | `schema` argument, else `Options.Database` |
| `MaxLength` | `CHARACTER_MAXIMUM_LENGTH` for `varchar(n)` and `char(n)`, else `-1`. A model's JSON schema gets it as `maxLength` |
| `Unsigned` | `COLUMN_TYPE` says `unsigned` |
| `Uuid`, `IsForeignKey`, `Virtual`, `Ignore`, `Aggregate` | always `false` |
| `Comment` | `COLUMN_COMMENT`, `''` without one. A model's JSON schema gets it as `description` |
| `ForeignKeyDescription`, `Converter` | always `null` |

`tableIndexes()` reads `INFORMATION_SCHEMA.STATISTICS` (the primary key is the index named `PRIMARY`; functional parts are left out and, like prefix parts (`SUB_PART`), mark the index `inexact`) and `tableForeignKeys()` reads `KEY_COLUMN_USAGE` with `REFERENTIAL_CONSTRAINTS`. MySQL creates an index for every foreign key column, so it reports indexes the other dialects do not.

A schema is a database here. `driver.schema().schemaExists(schema)` reads `INFORMATION_SCHEMA.SCHEMATA` (`MySqlSchemaExistsCompiler`); `tablesIn(schema?)` reads the tables and views of `INFORMATION_SCHEMA.TABLES` (`MySqlTablesInCompiler`), in `DATABASE()` when no schema is given: the connection's database, or the one a `USE` selected; empty when none is selected.

### `parseColumnDefault(raw, dataType, extra?)`

`INFORMATION_SCHEMA.COLUMNS.COLUMN_DEFAULT` is text, so `DEFAULT 0` on a `FLOAT` arrives as `'0'` and `DEFAULT (uuid())` as `'uuid()'`. `parseColumnDefault()` returns a `RawQuery` for an expression, which a new model leaves unset so the insert takes the default:

- `CURRENT_TIMESTAMP`, with or without a precision, of a `datetime` or `timestamp` column, as it is;
- any other default when `extra` contains `DEFAULT_GENERATED`, in the form a column definition needs: in parentheses (`(uuid())`) and without the backslashes MySQL puts before the quotes and backslashes of an expression (`_utf8mb4\'abc\'` becomes `(_utf8mb4'abc')`).

MySQL garbles non-ASCII characters of a string inside an expression in `COLUMN_DEFAULT` (`ż` comes back as `Å¼`). An insert takes the right default, but `migrate-diff` would write the garbled text when it modifies such a column: write that default by hand in the migration.

MySQL 5.7 and MariaDB do not write `DEFAULT_GENERATED`, so there only the first rule applies and any other expression stays text.

It returns a number when:

- `dataType` is `tinyint`, `smallint`, `mediumint`, `int`, `integer`, `bigint`, `float` or `double`; and
- `raw` is not blank and `Number(raw)` is finite.

Everything else returns `raw` unchanged: `null`, `undefined`, string defaults and `DECIMAL` / `NUMERIC` defaults, which stay strings like their values.

### `ResponseSchemaTypes`

`mysql2` returns `DECIMAL` and `NUMERIC` values as strings (`decimalNumbers` is off). `MySqlOrmDriver.ResponseSchemaTypes` maps `decimal`, `newdecimal` and `numeric` to `{ type: 'string' }`, and `buildModelJsonSchema(d, 'response')` uses it for the model's `ResponseSchema`. The request schema (`Schema`) keeps `DECIMAL` as a number.

### `TableExistsCompiler`

`schema().tableExists(name, schema?)` compiles through `MySqlTableExistsCompiler` and resolves `true` when one row comes back:

- with a schema (a MySQL database): `SELECT * FROM information_schema.tables WHERE table_schema = ? AND table_name = ? LIMIT 1;`
- without: `... WHERE table_name = ? AND table_schema = DATABASE() LIMIT 1;` The probe is scoped to the connection's own database, so a table of the same name in another database does not count.

`information_schema.tables` lists views too, so a view of that name reports the table as present.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Database` | `string` | | | Default schema of `schema().tableInfo()`. Required for reflection. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Table reflection | `CatalogReader`, `@NewInstance()`, resolved with `[driver]` by `schema().tableInfo()`, `tableIndexes()` and `tableForeignKeys()`; registered in `MySqlOrmDriver.resolve()` | `MySqlCatalogReader` | | Subclass it, call `super.tableInfo()` and enrich the descriptors; register it `.as(CatalogReader)` in a driver subclass's `resolve()`, after `super.resolve()`. |
| Default parsing | `parseColumnDefault(raw, dataType)` (exported function) | numeric literals only | | Call it from your own reader's `tableInfo()`; it has no registration. |
| Response schema types | `ResponseSchemaTypes` (public, readonly, on the driver) | `decimal`, `newdecimal`, `numeric` as strings | | Redeclare the property in a driver subclass. |
| Table-exists probe | `TableExistsCompiler`; `@NewInstance()`, constructor `(builder: TableExistsQueryBuilder)`; registered in `MySqlOrmDriver.resolve()` | `MySqlTableExistsCompiler` | | Implement `TableExistsCompiler.compile()` and register `.as(TableExistsCompiler)` after `super.resolve()`. |

### Table reflection: custom implementation

`MySqlCatalogReader.tableInfo()` leaves `IsForeignKey` and `ForeignKeyDescription` empty. This reader subclass fills them from `tableForeignKeys()`, so an admin screen built from model descriptors can link a column to the table it references.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { CatalogReader, IColumnDescriptor } from '@spinajs/orm';
import { MySqlCatalogReader, MySqlOrmDriver } from '@spinajs/orm-mysql';

@NewInstance()
export class LinkingMySqlCatalog extends MySqlCatalogReader {
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const columns = await super.tableInfo(name, schema);

    if (!columns) {
      return columns;
    }

    for (const key of await this.tableForeignKeys(name, schema)) {
      const column = columns.find((c) => c.Name === key.column);
      if (column) {
        column.IsForeignKey = true;
        column.ForeignKeyDescription = { From: key.column, Table: key.table, To: key.references };
      }
    }

    return columns;
  }
}

@Injectable('orm-driver-mysql')
@NewInstance()
export class LinkingMySqlDriver extends MySqlOrmDriver {
  public resolve(): void {
    super.resolve();
    this.Container.register(LinkingMySqlCatalog).as(CatalogReader);
  }
}
```

### Response schema types: custom implementation

A connection with `Options: { decimalNumbers: true }` needs a driver that also says that `DECIMAL` arrives as a number, or the generated OpenAPI response schema rejects every row.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

@Injectable('orm-driver-mysql-float-decimals')
@NewInstance()
export class FloatDecimalMySqlDriver extends MySqlOrmDriver {
  // for a connection with Options.decimalNumbers: true
  public readonly ResponseSchemaTypes: Readonly<Record<string, unknown>> = {};
}
```

### Table-exists probe: custom implementation

Count only base tables, so a view named like a migration's table does not make `createTableIfAbsent` skip the `CREATE TABLE`.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { ICompilerOutput, TableExistsCompiler, TableExistsQueryBuilder } from '@spinajs/orm';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

@NewInstance()
export class BaseTableExistsCompiler implements TableExistsCompiler {
  constructor(protected builder: TableExistsQueryBuilder) {}

  public compile(): ICompilerOutput {
    const schema = this.builder.Database ? 'table_schema = ?' : 'table_schema = DATABASE()';
    const bindings = this.builder.Database ? [this.builder.Database, this.builder.Table] : [this.builder.Table];

    return {
      bindings,
      expression: `SELECT * FROM information_schema.tables WHERE ${schema} AND table_name = ? AND table_type = 'BASE TABLE' LIMIT 1;`,
    };
  }
}

@Injectable('orm-driver-mysql')
@NewInstance()
export class StrictMigrationsMySqlDriver extends MySqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(BaseTableExistsCompiler).as(TableExistsCompiler);
  }
}
```

## Important behaviour

- A missing table returns `null`, as on SQLite, PostgreSQL and MSSQL. Whether a model whose table is missing fails `Orm.resolve()` is decided by `db.StrictTableCheck`, the same on every driver. See [Connections](../orm/01-connections.md).
- `NativeType` is `DATA_TYPE`, so a `BOOLEAN` column reflects as `tinyint` and gets no boolean converter by type. Mark it `@Bool()`.
- Every column of a multi-column unique index reflects as `Unique: true`, although each column alone is not unique.
- Reflection issues three queries per table at boot and runs them through `Lifecycle.withReconnect()`.
- `ResponseSchemaTypes` is keyed by `IColumnDescriptor.Type`, the lower-case `DATA_TYPE`.

## Best practices

- Set `Database` on every MySQL connection; reflection, `tableExists()` and the migration table depend on it.
- Apply migrations before the app serves ([`npx spinajs migrate-up`](../orm/31-running-migrations.md#deploying-migrations) in the deploy step): models then reflect the migrated columns. The app refuses to boot while a migration is pending, and `migrate-up` re-reads the tables its migrations touched.
- Declare `@Bool()`, `@DateTime()` and similar converters on columns whose `DATA_TYPE` does not say their JS type.

## Patterns and antipatterns

```ts
// Don't: rewrite NativeType to the full COLUMN_TYPE; converter lookup by type stops matching
column.NativeType = d.COLUMN_TYPE; // 'tinyint(1)'

// Do: keep NativeType, read the detail from the fields made for it
const positiveOnly = column.NativeType === 'int' && column.Unsigned;
```

## Examples

### List the nullable columns of the orders table

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';

export async function nullableOrderColumns(): Promise<string[]> {
  const shop = DI.resolve<OrmDriver>('OrmConnection', ['shop'])!;
  const columns = await shop.schema().tableInfo('orders');

  return (columns ?? []).filter((c) => c.Nullable).map((c) => c.Name);
}
```

### Read a column default as the column's type

```ts sample
import { parseColumnDefault } from '@spinajs/orm-mysql';

// 0 (number): a FLOAT default is a numeric literal
export const discount = parseColumnDefault('0', 'float');

// RawQuery('CURRENT_TIMESTAMP'): an expression, not a value
export const createdAt = parseColumnDefault('CURRENT_TIMESTAMP', 'datetime');

// RawQuery('(uuid())'): the third argument is the column's EXTRA
export const token = parseColumnDefault('uuid()', 'varchar', 'DEFAULT_GENERATED');

// '0.00' (unchanged): DECIMAL stays a string, like its values
export const total = parseColumnDefault('0.00', 'decimal');
```

## Related

- [Models](../orm/02-models.md): how reflected columns merge with decorator metadata.
- [JSON schema](../orm/11-json-schema.md): `Schema` and `ResponseSchema`, where `ResponseSchemaTypes` applies.
- [Migrations](../orm/10-migrations.md): how to write a migration that creates or changes a table.
- [Connection](01-mysql-driver.md): where `decimalNumbers` is set.
