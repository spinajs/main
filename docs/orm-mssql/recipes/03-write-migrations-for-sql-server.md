# Write migrations for SQL Server

The schema builder writes T-SQL on SQL Server, but a few builder types and changes behave differently than on MySQL or PostgreSQL. This recipe creates a table with types that are valid T-SQL, stores Unicode text and instants correctly, changes the table in a later migration, and makes each migration atomic.

## When to use

- You write the first migrations of an application that runs on SQL Server.
- You port migrations written for another driver and want to know what SQL Server refuses or stores differently.
- You need to change a column's type, nullability or name on SQL Server.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-mssql`, `@spinajs/orm-cli` for the `spinajs migrate-*` commands
- A connection set up as in [Connect to SQL Server](01-connect-to-sql-server.md), with `Migration: { Transaction: { Mode: MigrationTransactionMode.PerMigration } }`.
- The general migration workflow: [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md).

## Steps

1. Create the table with types that are valid T-SQL. Pick the text type by what the column holds:
   - `string(name, n)` is `VARCHAR(n)`: one byte per character in the database's code page. Give it a UTF-8 collation (SQL Server 2019 and later) to store any character, or use `text()` (`NVARCHAR(MAX)`).
   - `string(name, n).exact()` is `NVARCHAR(n) COLLATE Latin1_General_100_BIN2`: compared byte for byte, for codes and tokens.
   - `dateTime()` is `DATETIMEOFFSET(3)`, and `default().dateTime()` is `DEFAULT SYSDATETIMEOFFSET()`.

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('shop')
export class CreateCustomers_2026_12_13_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customers', (table) => {
      table.increments('Id');
      table.string('Email', 255).notNull().unique();
      table.string('Name', 200).collation('Latin1_General_100_CI_AS_SC_UTF8').notNull();
      table.string('ReferralCode', 16).exact();
      table.text('Notes');
      table.decimal('CreditLimit', 12, 2).notNull();
      table.boolean('Active').notNull();
      table.json('Preferences');
      table.dateTime('CreatedAt').notNull().default().dateTime();
      table.dateTime('LastLoginAt');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('customers').ifExists();
  }
}
```

2. Map the table to a model. `@CreatedAt()` stamps the row with `DateTime.utc()` in the constructor; the column's `DEFAULT` covers rows written by other clients.

```ts sample
import { Connection, CreatedAt, DateTime as DateTimeColumn, Model, ModelBase, Primary } from '@spinajs/orm';
import { DateTime } from 'luxon';
import '@spinajs/orm-mssql';

@Connection('shop')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;

  public CreditLimit: number;

  public Active: boolean;

  @CreatedAt()
  public CreatedAt: DateTime;

  @DateTimeColumn()
  public LastLoginAt: DateTime;
}

export async function recentlyActive(hours: number) {
  return await Customer.where('LastLoginAt', '>=', DateTime.utc().minus({ hours })).orderBy('LastLoginAt');
}
```

3. Change the table in a later migration. `alterTable()` sends one statement per change: dropped columns first, then each column change in the order you wrote it, then a table rename.

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('shop')
export class ExtendCustomers_2026_12_20_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('customers', (table) => {
      table.string('Phone', 32);
      // ALTER COLUMN restates the whole type and nullability: without notNull() the column becomes nullable
      table.string('Name', 300).collation('Latin1_General_100_CI_AS_SC_UTF8').notNull().modify();
      table.string('ReferralCode').rename('InviteCode');
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().alterTable('customers', (table) => {
      table.string('InviteCode').rename('ReferralCode');
      table.string('Name', 200).collation('Latin1_General_100_CI_AS_SC_UTF8').notNull().modify();
      table.dropColumn('Phone');
    });
  }
}
```

4. Apply them with `npx spinajs migrate-up`. With `PerMigration`, a migration that fails halfway is rolled back whole, `CREATE TABLE` and `ALTER TABLE` included.

## How it works

`MsSqlOrmDriver` registers T-SQL compilers in the connection's container, so the same builder calls compile differently than on other drivers:

| Builder call | T-SQL |
| --- | --- |
| `increments('Id')` | `[Id] INT NOT NULL IDENTITY(1,1) PRIMARY KEY` |
| `string(name, n)` | `VARCHAR(n)`; `NVARCHAR(n)` with `exact()` |
| `text()`, `json()` | `NVARCHAR(MAX)` |
| `boolean()`, `bit()` | `BIT` |
| `dateTime()`, `timestamp()` | `DATETIMEOFFSET(3)` |
| `default().dateTime()`, `default().date()` | `DEFAULT SYSDATETIMEOFFSET()`, `DEFAULT CAST(SYSUTCDATETIME() AS DATE)` |
| `collation(name)` | `COLLATE name` |
| `t.string(c, n).modify()` | `ALTER TABLE ... ALTER COLUMN [c] VARCHAR(n) NULL`, `NOT NULL` with `notNull()` |
| `t.string(old).rename(new)`, `t.rename(new)` | `EXEC sp_rename ...`, the table rename last |

- Values are written as ISO 8601 in UTC by `IsoDatetimeValueConverter`, and the pool runs with `useUTC: true`. A `DATETIMEOFFSET` column keeps the instant; a model reads it back as a luxon `DateTime` in UTC.
- SQL Server keeps DDL inside the transaction, so `PerMigration` and `PerRun` roll a failed migration back completely.

The full mapping is in [Schema dialect](../06-schema-dialect.md#column-types); datetime handling in [Value conversion](../07-value-conversion.md).

## Variations

- **One transaction for several migrations.** `Migration: { Transaction: { Mode: MigrationTransactionMode.PerRun } }` wraps consecutive migrations of the connection in one transaction: one failure rolls them all back.
- **A whole database in UTF-8.** Create it with `schema().createDatabase(name, (db) => db.ifNotExists().collation('Latin1_General_100_CI_AS_SC_UTF8'))`; then every `VARCHAR` column stores any character without a column collation. See [Create a tenant database](../06-schema-dialect.md#create-a-tenant-database-with-a-utf-8-collation).
- **Views you redeploy.** `createView(name, (v) => v.orReplace().as(...))` compiles to `CREATE OR ALTER VIEW`.
- **A T-SQL feature the builder has no call for**, such as a filtered unique index. Run it with `raw()` inside `up()`: `await connection.schema().raw('CREATE UNIQUE INDEX [UX_customers_phone] ON [dbo].[customers] ([Phone]) WHERE [Phone] IS NOT NULL')`.

## Pitfalls

- **`string()` is not Unicode.** A plain `VARCHAR` column in a non-UTF-8 collation turns characters outside its code page into `?`. Use a UTF-8 collation, `text()` or `exact()` for user-entered text.
- **An unset `NOT NULL` column with only an expression default is refused by the model.** `DEFAULT SYSDATETIMEOFFSET()` does not help a model insert: the model throws `Field CreatedAt cannot be null` before it sends anything. Set the value in the model, as `@CreatedAt()` does, or make the column nullable.
- **Types that are not T-SQL.** `mediumint`, `double`, `float(p, s)`, `tinyblob`, `mediumblob` and `longblob` keep their MySQL spelling and fail on the server. Use `int`, `decimal`, `binary`.
- **`modify()` changes only type, collation and nullability.** `default()`, `autoIncrement()`, `primaryKey()` or `unique()` in a `modify()` throw `NotSupported`; change those constraints with `schema().raw()`.
- **No column order.** `after()` throws `NotSupported`: SQL Server appends new columns.
- **No `CREATE TEMPORARY TABLE`, no `charset()`, no `cloneTable()`.** They throw. A temporary table is a `#name` table created with `raw()`; use `collation()` instead of `charset()`.
- **`enum()` and `set()` are `NVARCHAR(255)`.** The allowed values are not enforced by the database.
- **Dropping a column that has a default** fails until its default constraint is dropped with `raw()`.

## See also

- [Schema dialect](../06-schema-dialect.md)
- [Value conversion](../07-value-conversion.md)
- [Transactions](../03-transactions.md): transactional DDL
- [Migrations](../../orm/10-migrations.md#transaction-modes): transaction modes and locking
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
