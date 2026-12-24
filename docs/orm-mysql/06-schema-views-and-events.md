# Schema, views and events

`MySqlOrmDriver` registers the MySQL DDL compilers: column types, `ALTER TABLE`, `TRUNCATE`, table clones, views and scheduled events. The schema builder API is in [Schema builder](../orm/09-schema-builder.md); this page is what MySQL emits and what it cannot do.

## How it works

1. A migration or your code calls `driver.schema().createTable()`, `alterTable()`, `createView()`, `createEvent()`, `cloneTable()` or `truncate()`.
2. Awaiting the builder calls `toDB()`, which resolves the compiler for its token from the connection's container. `MySqlOrmDriver.resolve()` registered the MySQL set (table below).
3. A compiler returns one `ICompilerOutput` or an array. `SqlDriver.execute()` sends an array one statement after another, in compile order, one `executeOnDb()` per statement, with `QueryContext.Schema`.
4. `executeOnDb()` resolves the raw `mysql2` result. Errors go through `mapMySqlError()` (see [MySQL driver](01-mysql-driver.md#errors)) and are retried only on transport failure.

| Token | MySQL registers | Emits |
| --- | --- | --- |
| `ColumnQueryCompiler` | `MySqlColumnQueryCompiler` | `` `name` TYPE [UNSIGNED] [CHARACTER SET '...'] [COLLATE '...'] [NOT NULL \| NULL] [DEFAULT ...] [AUTO_INCREMENT] [COMMENT '...'] [UNIQUE] ``; `NULL` only on a `TIMESTAMP` without `notNull()`; `exact()` fills the character set and collation, see below |
| `AlterTableQueryCompiler` | `SqlAlterTableQueryCompiler` | one `ALTER TABLE` per dropped column (`` DROP COLUMN `c` ``), rename and changed column |
| `IndexQueryCompiler` | `SqlIndexQueryCompiler` (from `SqlDriver`) | `` CREATE [UNIQUE] INDEX `i` ON `t` (...) ``, or `` DROP INDEX `i` ON `t` `` after `drop()` |
| `AlterColumnQueryCompiler` | `SqlAlterColumnQueryCompiler` | `ADD <column> [AFTER x]`, `MODIFY <column>`, `RENAME COLUMN a TO b` |
| `DefaultValueBuilder` | `SqlDefaultValueBuilder` | `date()`: `(CURRENT_DATE())`; `dateTime()`: `CURRENT_TIMESTAMP(3)`, the precision of a `DATETIME(3)` column; `value(v)`; `raw(q)`. Both read the session clock, in the session zone (`TimeZone`, see [MySQL driver](01-mysql-driver.md)). |
| `TruncateTableQueryCompiler` | `SqlTruncateTableQueryCompiler` | `TRUNCATE TABLE <table>` |
| `TableCloneQueryCompiler` | `SqlTableCloneQueryCompiler` | `CREATE [TEMPORARY] TABLE t LIKE src`, then for a deep clone `INSERT INTO t SELECT ...` |
| `CreateViewCompiler` | `MySqlCreateViewCompiler` | `CREATE [OR REPLACE] [ALGORITHM=...] [SQL SECURITY ...] VIEW ... AS ... [WITH [CASCADED\|LOCAL] CHECK OPTION]` |
| `EventQueryCompiler`, `DropEventQueryCompiler` | `SqlEventQueryCompiler`, `SqlDropEventQueryCompiler` | `CREATE EVENT ... ON SCHEDULE ...`, `DROP EVENT [IF EXISTS]` |
| `LimitQueryCompiler` | `SqlLimitQueryCompiler` | `LIMIT ? [OFFSET ?]` (an offset alone writes `LIMIT 18446744073709551615 OFFSET ?`) |
| `SelectQueryCompiler` | `MySqlSelectQueryCompiler` | `WITH RECURSIVE`; refuses `distinct()` on a recursive query with `NotSupported` before anything is sent, because MySQL forbids `DISTINCT` in the recursive member |

`exact()` on a column without `collation()` writes `CHARACTER SET '<charset>' COLLATE '<charset>_bin'`, where `<charset>` is the column's `charset()` or `utf8mb4`. With `collation()` the given collation is written instead. The `_bin` collations are PAD SPACE: `'a'` and `'a '` compare equal.

### Column types

| Schema builder type | MySQL |
| --- | --- |
| `string(name, n?)` | `VARCHAR(n)`, default `255` |
| `text`, `tinytext`, `mediumtext`, `longtext` | the same names |
| `int`, `tinyint`, `smallint`, `mediumint`, `bigint`, `bit` | the same names |
| `float`, `double`, `decimal` (`precision?`, `scale?`) | `TYPE(precision,scale)`, defaults `8,2` |
| `boolean` | `BOOLEAN` (stored as `TINYINT(1)`) |
| `date`, `time` | `DATE`, `TIME` |
| `dateTime` | `DATETIME(3)`: keeps the milliseconds of a JS `Date` |
| `timestamp` | `TIMESTAMP(3)` |
| `enum(name, values)` | `ENUM('a','b')` |
| `set(name, values)` | `SET('a','b')` |
| `json` | `JSON` (`supportedFeatures().nativeJson` is `true`) |
| `binary(name, n?)` | `BINARY(n)`, default `255` |
| `uuid(name)` | `BINARY(16)`, written by `UuidConverter` |
| `tinyblob`, `mediumblob`, `longblob` | the same names |

### Nullable `TIMESTAMP` columns

A schema builder column is nullable unless `notNull()`. `MySqlColumnQueryCompiler` writes `NULL` after a `TIMESTAMP` column without `notNull()`, so it stays nullable under either value of the server's `explicit_defaults_for_timestamp`:

| Server | Without the `NULL` attribute | With it |
| --- | --- | --- |
| MySQL 8.0 (`explicit_defaults_for_timestamp=ON`) | nullable | nullable |
| MySQL 5.7 default (`explicit_defaults_for_timestamp=OFF`) | `NOT NULL`, and after the first such column `DEFAULT '0000-00-00 00:00:00'`, which the strict `sql_mode` refuses: `Invalid default value` | nullable |

Every other type compiles as in `SqlColumnQueryCompiler`. The `ADD` and `MODIFY` column changes of `alterTable()` go through the same compiler (`SqlAlterColumnQueryCompiler._columnDefinition()`), so they write `NULL` too.

### Views

`MySqlCreateViewCompiler` extends `SqlCreateViewQueryCompiler` with `Engine = 'mysql'` and overrides three hooks:

- `_replace()`: `OR REPLACE` after `orReplace()`.
- `_prefixOptions()`: `ALGORITHM=<value>` and `SQL SECURITY <value>` from `algorithm()` and `security()`.
- `_checkOption()`: `checkOptionSql()`, so `checkOption()`, `checkOption('CASCADED')` and `checkOption('LOCAL')` all work.

`ifNotExists()` and `temporary()` throw `MethodNotImplemented('mysql does not support IF NOT EXISTS')` and `('... TEMPORARY')`. Bindings in the view body are written into the SQL by `MySqlLiteralQuoter`. See [View compiler hooks](../orm-sql/06-view-compiler-hooks.md).

### Events

`supportedFeatures().events` is `true`. `createEvent('cleanup', e => e.every(3, 'MINUTE').comment("it's a cleanup").do(raw))` compiles to:

```sql
CREATE EVENT `cleanup`
ON SCHEDULE EVERY 3 MINUTE
ON COMPLETION NOT PRESERVE
ENABLE
COMMENT 'it\'s a cleanup'
DO DELETE FROM ...
```

The server runs events only when `event_scheduler` is `ON`; creating one needs the `EVENT` privilege.

### DDL is not transactional

MySQL commits implicitly before and after `CREATE`, `ALTER`, `DROP`, `TRUNCATE` and `RENAME`. Consequences:

- `Migration.Transaction.Mode = PerMigration` or `PerRun` opens a transaction, but a migration that fails after its third `CREATE TABLE` leaves all three applied.
- A data change made before DDL in the same transaction is committed by that DDL.
- A data change made after the DDL stays in the transaction. The driver runs a transaction with `autocommit = 0`, so the transaction's `COMMIT` or rollback decides it (see [Transactions](03-transactions.md#important-behaviour)).
- `down()` may run against a half-applied `up()`.
- Under `PerRun` this includes the tracking rows: when a later migration of the same run fails, the "finished" rows of the migrations since the last DDL are rolled back while their DDL stays, so the next run sees them as interrupted and runs them again. On MySQL prefer `PerMigration`, where each migration's tracking row commits with it. The default, `None`, is not affected.

#### Repairing a `PerRun` run that hit this

Example: migration `A` created a table, then `B` failed in the same run. `A`'s table exists, but its tracking row says started, not finished. The next `migrate-up` would run `A` again, its `CREATE TABLE` would fail, and the run would stay blocked on `A`. Before you run `migrate-up` again:

1. Run `npx spinajs migrate-status`. `B` shows as failed. Each migration whose DDL stayed shows as interrupted.
2. For each interrupted migration, compare its `up()` with the database. Its DDL is applied. A data change it made after its last DDL was rolled back.
3. If nothing of it is missing, or you applied the missing data change by hand, record it as applied: `npx spinajs migrate-resolve --name A_2026_11_01_00_00_00 --applied`. Otherwise undo its DDL by hand and record `--rolled-back`, so that the next run applies it whole.
4. Fix `B`, record its outcome with `migrate-resolve` as [Resolving failed migrations](../orm-cli/04-resolving-failed-migrations.md) describes, set `Migration.Transaction.Mode` to `PerMigration`, and run `migrate-up`.

### Migrations

- The tracking table defaults to `spinajs_migration` and is created with `createTableIfAbsent`, scoped to the connection's own database (`table_schema = DATABASE()`).
- The statements of a multi-statement compile run one after another, in compile order. Inside a transaction they run on the transaction's connection; outside one, each may take a different pooled connection.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.MigrationCheck` | `string` | `fail` | `fail`, `warn`, `off` | What `Orm.resolve()` does with pending or failed migrations; `Migration.Check` overrides it per connection. See [Migrations](../orm/10-migrations.md#configuration). |
| `db.Connections[].Migration.Table` | `string` | `spinajs_migration` | | Tracking table. |
| `db.Connections[].Migration.Transaction.Mode` | `MigrationTransactionMode` | `None` | `None`, `PerMigration`, `PerRun` | Wraps migrations in a transaction; DDL still commits implicitly. |

Server settings this page depends on: `event_scheduler = ON` for events; MySQL 8.0 or MariaDB 10.5.2 for `RENAME COLUMN`; MySQL 8.0.13 for `default().date()`, which writes an expression default. Nullable `TIMESTAMP` columns work with either `explicit_defaults_for_timestamp` value.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| View compiler | `CreateViewCompiler`; `@NewInstance() @Inject(Container)`, constructor `(container, builder)` | `MySqlCreateViewCompiler` | | Extend `MySqlCreateViewCompiler`, or `SqlCreateViewQueryCompiler` from `@spinajs/orm-sql`, override the hooks, register `.as(CreateViewCompiler)` after `super.resolve()`. |
| Column compiler | `ColumnQueryCompiler`; `@NewInstance()`, constructor `(builder: ColumnQueryBuilder)` | `MySqlColumnQueryCompiler` | `SqlColumnQueryCompiler` (no `NULL` attribute) | Extend `MySqlColumnQueryCompiler`, override `explicitNull()`, `charsetName()`, `collationName()` or `compile()`; register `.as(ColumnQueryCompiler)` after `super.resolve()`. `SqlTableQueryCompiler` and `SqlAlterColumnQueryCompiler` resolve it once per column. |
| Alter compilers | `AlterTableQueryCompiler`, `AlterColumnQueryCompiler` | `SqlAlterTableQueryCompiler`, `SqlAlterColumnQueryCompiler` | | Extend; `SqlAlterColumnQueryCompiler` has one hook per alteration type. See [Query compilers](../orm-sql/02-query-compilers.md). |
| Default values | `DefaultValueBuilder` | `SqlDefaultValueBuilder` | | Extend and override `date()` / `dateTime()`; register `.as(DefaultValueBuilder)`. |
| Clone, truncate | `TableCloneQueryCompiler`, `TruncateTableQueryCompiler` | `SqlTableCloneQueryCompiler`, `SqlTruncateTableQueryCompiler` | | Extend the `Sql*` class, register under its token. |
| Event compilers | `EventQueryCompiler`, `DropEventQueryCompiler` | `SqlEventQueryCompiler`, `SqlDropEventQueryCompiler` | `Unsupported*` classes on the other drivers | Extend, register under its token. |
| Unique keys | `TableKeyOperations`; `@NewInstance()`, resolved with `[driver]` by `alterTable()` with a `dropUnique()` | `MySqlTableKeyOperations` (exported): `DROP INDEX ... ON` for each unique index over the columns, outside a transaction because MySQL DDL commits on its own | | Extend, register `.as(TableKeyOperations)` after `super.resolve()`. See [Drop a unique key the database named](../orm/09-schema-builder.md#drop-a-unique-key-the-database-named). |

### View compiler: custom implementation

MySQL defaults a view to `SQL SECURITY DEFINER`: it runs with its creator's privileges. This compiler makes `INVOKER` the default, so a reporting user reads only what its own grants allow, unless a migration asks for `security('DEFINER')`.

```ts sample
import { Container, Inject, Injectable, NewInstance } from '@spinajs/di';
import { CreateViewCompiler, CreateViewQueryBuilder } from '@spinajs/orm';
import { SqlCreateViewQueryCompiler } from '@spinajs/orm-sql';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

@NewInstance()
@Inject(Container)
export class InvokerByDefaultViewCompiler extends SqlCreateViewQueryCompiler {
  protected Engine = 'mysql';

  constructor(container: Container, builder: CreateViewQueryBuilder) {
    super(container, builder);
  }

  protected _replace(): string {
    return this.builder.Replace ? 'OR REPLACE' : '';
  }

  protected _prefixOptions(): string {
    const options: string[] = [];

    if (this.builder.Algorithm) {
      options.push(`ALGORITHM=${this.builder.Algorithm}`);
    }

    options.push(`SQL SECURITY ${this.builder.Security ?? 'INVOKER'}`);

    return options.join(' ');
  }

  protected _checkOption(): string {
    return this.checkOptionSql();
  }
}

@Injectable('orm-driver-mysql')
@NewInstance()
export class InvokerViewsMySqlDriver extends MySqlOrmDriver {
  public resolve() {
    super.resolve();
    this.Container.register(InvokerByDefaultViewCompiler).as(CreateViewCompiler);
  }
}
```

## Important behaviour

- A multi-statement compile (`alterTable()` with several changes, `cloneTable()` with `deepClone()`) is sent one statement after another, in compile order. Outside a transaction each statement may take a different pooled connection.
- `comment()`, `enum()` and `set()` members and string defaults double single quotes only, and MySQL reads a backslash in them as an escape. Double it: `comment('C:\\\\temp')` stores `C:\temp`.
- `TRUNCATE TABLE` resets the auto-increment counter and cannot be rolled back.
- `onDelete` / `onUpdate` foreign keys need InnoDB tables; MyISAM accepts the syntax and ignores the constraint.
- A view body has no placeholders: its bindings are inlined by `MySqlLiteralQuoter`, which escapes backslashes (`'it\'s'`).
- `algorithm()`, `security()` and `checkOption()` reject values outside their lists, because those values reach the SQL unquoted.
- A column written by hand as plain `DATETIME` or `TIMESTAMP` keeps second precision: MySQL rounds the milliseconds `SqlDatetimeValueConverter` writes, so a value read back differs from the one saved. `dateTime()` and `timestamp()` create `(3)` columns.
- `time()` creates a plain `TIME`, which keeps second precision too: a `TimeSpan` of `00:00:01.600` is stored as `00:00:02`. Create the column as `TIME(3)` with raw DDL to keep the milliseconds `SqlTimeValueConverter` writes.
- `driver.Transactions.lockTableShared(t)` is `SELECT COUNT(*) FROM <t> FOR UPDATE`, not `LOCK TABLES`, which would commit the open transaction. It is exclusive, so the locks reach the clustered records even when the count scans a secondary index. Its row locks keep writers out until commit under `REPEATABLE READ`; plain (non-locking) reads go on. Outside a transaction it throws `InvalidOperation`. See [Shared table lock](../orm/08-transactions.md#shared-table-lock).

## Best practices

- Keep one DDL change per migration step, so a partial failure is easy to reason about.
- Write `down()` with `ifExists()` on every drop, since it may run after a half-applied `up()`.
- Guard event migrations with `supportedFeatures().events`, so the same migration runs on SQLite in tests.

## Patterns and antipatterns

```ts
// Don't: a rename next to another change; the rename is sent first, so the next ALTER names a table that is gone
await connection.schema().alterTable('invoices', (t) => {
  t.rename('invoice');
  t.int('DueDays').addColumn();
});

// Do: rename last, in a call of its own
await connection.schema().alterTable('invoices', (t) => t.int('DueDays').addColumn());
await connection.schema().alterTable('invoices', (t) => t.rename('invoice'));
```

## Examples

### Create the orders table and a paid-orders view

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('shop')
export class ShopOrders_2026_10_17_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('orders', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('CustomerId').notNull();
      t.decimal('Total', 10, 2).notNull();
      t.boolean('Paid').notNull().default().value(0);
      t.dateTime('CreatedAt').notNull().default().dateTime();
    });

    await connection.schema().createView('paid_orders', (v) => {
      v.orReplace()
        .algorithm('MERGE')
        .security('INVOKER')
        .as((q) => q.from('orders').where('Paid', 1));
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropView('paid_orders').ifExists();
    await connection.schema().dropTable('orders').ifExists();
  }
}
```

### Purge expired password-reset tokens every hour

```ts sample
import { Migration, OrmDriver, OrmMigration, RawQuery } from '@spinajs/orm';

@Migration('shop')
export class PurgeResetTokens_2026_10_17_10_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    if (!connection.supportedFeatures().events) {
      return;
    }

    await connection.schema().createEvent('purge_reset_tokens', (event) => {
      event
        .every(1, 'HOUR')
        .comment('Delete password-reset tokens older than a day')
        .do(new RawQuery('DELETE FROM password_resets WHERE CreatedAt < NOW() - INTERVAL 1 DAY'));
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    if (!connection.supportedFeatures().events) {
      return;
    }

    await connection.schema().dropEvent('purge_reset_tokens').ifExists();
  }
}
```

## Related

- [Schema builder](../orm/09-schema-builder.md): the builder API and the dialect support table.
- [Migrations](../orm/10-migrations.md): `@Migration`, transaction modes.
- [Running migrations](../orm/31-running-migrations.md): the tracking table.
- [View compiler hooks](../orm-sql/06-view-compiler-hooks.md): every hook `SqlCreateViewQueryCompiler` offers.
- [Query compilers](../orm-sql/02-query-compilers.md): the shared `Sql*` compilers MySQL registers.
- [Set membership and literal quoting](07-set-membership-and-literals.md): how view and event bodies are quoted.
