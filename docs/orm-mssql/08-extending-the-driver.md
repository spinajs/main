# Extending the driver

Every T-SQL behaviour of `@spinajs/orm-mssql` is a class registered in the connection's own DI container, or a method of `MsSqlOrmDriver`. Subclass the driver, override a method or register a different class after `super.resolve()`, and select the subclass per connection or for every MSSQL connection. A replacement extends the exported MSSQL class where there is one, else the shared class from `@spinajs/orm-sql` or the abstract token from `@spinajs/orm`.

Exported classes to extend: `MsSqlOrmDriver`, `MsSqlServerResponseMapper`, `MsSqlSqlExpressions`, `MsSqlClockQueryCompiler`, `MsSqlStartsWithStatement`, `MsSqlWhereStatement`, `MsSqlCatalogReader`, `MsSqlTableKeyOperations`, `MsSqlTransactions`, `MsSqlMigrationLock` and `MsSqlMigrationService`. The compilers and quoters are not exported.

## How it works

1. **Subclass.** `class MyDriver extends MsSqlOrmDriver`, decorated `@Injectable('<driver string>')` and `@NewInstance()`. The parent's `@Injectable('orm-driver-mssql')` is not inherited.
2. **Override `resolve()`.** Call `super.resolve()` first. It runs `OrmDriver.resolve()` (child container, logger, standard converters), `SqlDriver.resolve()` (shared SQL classes) and `MsSqlOrmDriver.resolve()` (the T-SQL classes below), in that order.
3. **Register.** `this.Container.register(MyClass).as(<token>)`. The container returns the last registration of a token, so yours wins.
4. **Override methods.** `connect()`, `executeOnDb()`, `isTransportError()`, `supportedFeatures()` and the transaction primitives are plain methods; call `super` to keep the stock behaviour. The catalog reads (`schema().tableInfo()`, `tableIndexes()`, `tableForeignKeys()`) are not driver methods: subclass `MsSqlCatalogReader`, call `super` where the stock read still applies, and register it `.as(CatalogReader)` in your `resolve()`.
5. **Select.** A connection with `Driver: '<driver string>'` resolves your subclass. Or register it under the stock string with `DI.register(MyDriver).as('orm-driver-mssql')` before `Orm` resolves, and every MSSQL connection uses it.

Errors: a `Driver` string with no registration throws `OrmException('ORM connection driver <Driver> not registered')` at boot. A registration made before `super.resolve()` is overwritten.

```mermaid
sequenceDiagram
  participant Orm
  participant D as MyDriver
  participant C as driver.Container
  Orm->>D: resolve '<driver string>' with the connection entry
  D->>C: super.resolve(): OrmDriver, SqlDriver, MsSqlOrmDriver registrations
  D->>C: register(MyClass).as(token)
  Orm->>D: connect()
  Note over Orm,C: queries on this connection resolve token from C: MyClass
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | none | any string a driver class is registered under | Selects the driver class for that connection. |

```ts
export default {
  db: {
    DefaultConnection: 'shop',
    Connections: [
      { Name: 'shop', Driver: 'orm-driver-mssql-shop', Host: 'sql.internal', User: 'app', Password: 'secret', Database: 'shop', Options: { Schema: 'dbo' } },
      { Name: 'legacy', Driver: 'orm-driver-mssql', Host: 'sql-old.internal', User: 'app', Password: 'secret', Database: 'erp' },
    ],
  },
};
```

## Services and extension points

### The driver

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| SQL Server driver | `'orm-driver-mssql'` in the root container; `@NewInstance()`, one per connection | `MsSqlOrmDriver` | none shipped | Subclass with its own `@Injectable('<string>')`, or `DI.register(Sub).as('orm-driver-mssql')` before `Orm` resolves. |

Methods a subclass overrides:

| Method | Visibility | Stock behaviour | Page |
| --- | --- | --- | --- |
| `connect()`, `disconnect()`, `ping()` | public | one `mssql.ConnectionPool` per connection; `SELECT 1` | [Connection](01-configuration.md) |
| `connectionConfig()` | protected | the `mssql.config` `connect()` passes, with `useUTC: true` | [Connection](01-configuration.md) |
| `executeOnDb(stmt, params, context)` | public | backticks stripped, `@p<n>` parameters, result shaped by context | [Executing statements](02-executing-statements.md) |
| `executeStreamOnDb(stmt, params, { batchSize })` | public | rows in `mssql` stream mode on a pooled connection of its own | [Executing statements](02-executing-statements.md#streaming-rows) |
| `openDedicatedPool(appName?)`, `dedicatedPoolConfig(appName?)` | public, protected | a pool of one connection the caller closes | [Connection](01-configuration.md#services-and-extension-points) |
| `tableSchemaName()` | public | `Options.Schema`, else `dbo` | [Schema dialect](06-schema-dialect.md) |
| `isTransportError(err)` | protected | not used: `executeOnDb()` does not retry | [Executing statements](02-executing-statements.md#retry-statements-after-a-dropped-connection) |
| `_begin`, `_commit`, `_rollback`, `_savepoint`, `_releaseSavepoint`, `_rollbackToSavepoint`, `_dispose` | protected | `mssql.Transaction`, `SAVE TRANSACTION` | [Transactions](03-transactions.md) |
| `SupportedIsolationLevels` | public property | all four | [Transactions](03-transactions.md) |
| `supportedFeatures()` | public | `{ events: false, insertReturning: false, concurrentTransactions: true, nativeJson: false, streaming: true, upsertGuard: true, tableIndexes: true, tableForeignKeys: true }` | [Inserts and upserts](04-inserts-and-upserts.md) |
| `MsSqlTransactions.lockTableShared(table)`, on `driver.Transactions`; extend `MsSqlTransactions` and register it `.as(Transactions)` after `super.resolve()` | public | `SELECT COUNT(*) FROM <table> WITH (TABLOCK, HOLDLOCK)` inside the transaction | [Transactions](../orm/08-transactions.md#shared-table-lock) |
| `MaxBindings`, `MaxInsertRows` | public property | `2000` parameters per statement (the server allows 2100), `1000` rows per `VALUES` list | [SQL helpers](../orm/17-sql-helpers.md#batches) |
| `resolve()` | public | registers the tokens below | this page |

### What the driver registers

`MsSqlOrmDriver.resolve()` registers these in `this.Container`, on top of [what `SqlDriver.resolve()` registers](../orm-sql/01-sql-driver.md#what-sqldriverresolve-registers). Lifetime is new instance per resolve unless noted.

| Token (`@spinajs/orm`) | MSSQL implementation | Replaces | Page |
| --- | --- | --- | --- |
| `IdentifierQuoter` | `BracketIdentifierQuoter` | nothing (`SqlDriver` registers none) | [Query dialect](05-query-dialect.md) |
| `CatalogReader` | `MsSqlCatalogReader`: `schema().tableInfo()` (`INFORMATION_SCHEMA`), `tableIndexes()`, `tableForeignKeys()` | the base class, which refuses every read | [Connection](01-configuration.md#important-behaviour), [Schema dialect](06-schema-dialect.md) |
| `LiteralQuoter` | `MsSqlLiteralQuoter` | nothing | [Query dialect](05-query-dialect.md#literal-quoting-custom-implementation) |
| `TableAliasCompiler` | `MsSqlTableAliasCompiler` | `SqlTableAliasCompiler` | [Query dialect](05-query-dialect.md) |
| `LimitQueryCompiler` | `MsSqlLimitCompiler` | nothing | [Query dialect](05-query-dialect.md#paging-custom-implementation) |
| `OrderByQueryCompiler` | `MsSqlOrderByCompiler` | `SqlOrderByQueryCompiler` | [Query dialect](05-query-dialect.md) |
| `SelectQueryCompiler` | `MsSqlSelectQueryCompiler` (row locks as table hints, recursive CTE) | `SqlSelectQueryCompiler` | [Query dialect](05-query-dialect.md) |
| `JoinStatement` | `MsSqlJoinStatement` (joined tables named with database and schema) | `SqlJoinStatement` | [Query dialect](05-query-dialect.md) |
| `DeleteQueryCompiler` | `MsSqlDeleteQueryCompiler` | `SqlDeleteQueryCompiler` | [Query dialect](05-query-dialect.md) |
| `InSetStatement` | `MsSqlInSetStatement` | `SqlInSetStatement` | [Query dialect](05-query-dialect.md) |
| `InStatement` | `MsSqlInStatement` (`OPENJSON` above 200 values) | `SqlInStatement` | [Query dialect](05-query-dialect.md) |
| `StartsWithStatement` | `MsSqlStartsWithStatement` | `SqlStartsWithStatement` | [Query dialect](05-query-dialect.md) |
| `WhereStatement` | `MsSqlWhereStatement` (escapes `[` in a `LikeLiteral`) | `SqlWhereStatement` | [Query dialect](05-query-dialect.md) |
| `ColumnMethodStatement` | `MsSqlColumnMethodStatement` (`AVG` with its fraction) | `SqlColumnMethodStatement` | [Query dialect](05-query-dialect.md) |
| `TextWrapper` | `MsSqlTextWrapper` (`NVARCHAR(4000)`) | `SqlTextWrapper` | [Query dialect](05-query-dialect.md) |
| `DateWrapper`, `DateTimeWrapper` | `MsSqlDateWrapper` (the UTC date), `MsSqlDateTimeWrapper` (`DATETIMEOFFSET`) | `SqlDateWrapper`, `SqlDateTimeWrapper` | [Query dialect](05-query-dialect.md) |
| `InsertQueryCompiler` | `MsSqlInsertQueryCompiler` | `SqlInsertQueryCompiler` | [Inserts and upserts](04-inserts-and-upserts.md) |
| `OnDuplicateQueryCompiler` | `MsSqlOnDuplicateQueryCompiler` | nothing | [Inserts and upserts](04-inserts-and-upserts.md#upsert-compiler-custom-implementation) |
| `TableExistsCompiler` | `MsSqlTableExistsCompiler` | nothing | [Schema dialect](06-schema-dialect.md) |
| `SchemaExistsCompiler`, `TablesInCompiler` | `MsSqlSchemaExistsCompiler`, `MsSqlTablesInCompiler` | nothing | [Schema dialect](06-schema-dialect.md) |
| `IndexQueryCompiler` | `MsSqlIndexQueryCompiler` | `SqlIndexQueryCompiler` | [Schema dialect](06-schema-dialect.md) |
| `TableKeyOperations` | `MsSqlTableKeyOperations` (exported) | the base class | [Schema dialect](06-schema-dialect.md#services-and-extension-points) |
| `TableQueryCompiler` | `MsSqlTableQueryCompiler` | `SqlTableQueryCompiler` | [Schema dialect](06-schema-dialect.md) |
| `ColumnQueryCompiler` | `MsSqlColumnQueryCompiler` | nothing | [Schema dialect](06-schema-dialect.md#column-definition-custom-implementation) |
| `AlterTableQueryCompiler` | `MsSqlAlterTableQueryCompiler` | nothing | [Schema dialect](06-schema-dialect.md#altering-tables) |
| `AlterColumnQueryCompiler` | `MsSqlAlterColumnQueryCompiler` | nothing | [Schema dialect](06-schema-dialect.md#altering-tables) |
| `SqlExpressions` | `MsSqlSqlExpressions` (exported) | the base `SqlExpressions`, which throws | [SQL helpers](../orm/17-sql-helpers.md#dialect-expressions) |
| `CreateDatabaseCompiler` | `MsSqlCreateDatabaseQueryCompiler` | `SqlCreateDatabaseQueryCompiler` | [Schema dialect](06-schema-dialect.md) |
| `DropDatabaseCompiler` | `MsSqlDropDatabaseQueryCompiler` | `SqlDropDatabaseQueryCompiler` | [Schema dialect](06-schema-dialect.md) |
| `CreateViewCompiler` | `MsSqlCreateViewCompiler` | nothing | [Schema dialect](06-schema-dialect.md) |
| `TruncateTableQueryCompiler` | `SqlTruncateTableQueryCompiler` (shared, claimed explicitly) | nothing | [Schema dialect](06-schema-dialect.md) |
| `TableCloneQueryCompiler` | `MsSqlTableCloneQueryCompiler` (throws `MethodNotImplemented`) | nothing | [Schema dialect](06-schema-dialect.md) |
| `EventQueryCompiler`, `DropEventQueryCompiler` | `UnsupportedEventQueryCompiler`, `UnsupportedDropEventQueryCompiler` | nothing | [Schema dialect](06-schema-dialect.md) |
| `DatetimeValueConverter` | `IsoDatetimeValueConverter` (`@spinajs/orm-sql`) | `SqlDatetimeValueConverter` | [Value conversion](07-value-conversion.md) |
| `ServerResponseMapper` | `MsSqlServerResponseMapper` | nothing | [Inserts and upserts](04-inserts-and-upserts.md#insert-response-mapper-custom-implementation) |
| `DefaultValueBuilder` | `MsSqlDefaultValueBuilder` | nothing | [Schema dialect](06-schema-dialect.md#column-defaults-custom-implementation) |
| `ClockQueryCompiler` | `MsSqlClockQueryCompiler` (`now()`: `SYSDATETIMEOFFSET()`) | the base `ClockQueryCompiler`, which refuses `now()`, `ago()` and `epochMillis()` | [Query dialect](05-query-dialect.md) |
| `Transactions` | `MsSqlTransactions` (exported): `lockTableShared()` | `Transactions` | [Transactions](03-transactions.md) |
| `MigrationLock` | `MsSqlMigrationLock` (exported): `sp_getapplock` | `MigrationLock`, the lock table alone | [Connection](01-configuration.md#migration-lock) |
| `DefaultMigrationService` | `MsSqlMigrationService` (exported; refuses a migration table outside `Options.Schema`). A connection's own `Migration.Service` is not replaced; extend `MsSqlMigrationService` instead of `DefaultMigrationService` to keep the refusal | `DefaultMigrationService` | [Connection](01-configuration.md) |

### A driver for tests: custom implementation

Override the transport to compile T-SQL without a server. `executeOnDb()` returns no rows, and `connect()` does nothing, so `Orm` boots and builders compile with every MSSQL registration in place:

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';

/** The real MSSQL dialect with the database taken out. */
@Injectable('orm-driver-mssql-offline')
@NewInstance()
export class OfflineMsSqlDriver extends MsSqlOrmDriver {
  public readonly sent: Array<{ sql: string; bindings: unknown[] }> = [];

  public async executeOnDb(stmt: string, params: any[]): Promise<any> {
    this.sent.push({ sql: stmt, bindings: params });
    return [];
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public async connect(): Promise<OrmDriver> {
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    return this;
  }
}
```

## Important behaviour

- **Registrations are per connection.** Each driver instance owns a child container, so a subclass's registrations affect only connections that use it.
- **Root registrations do not override driver tokens.** `DI.register(MyCompiler).as(OrderByQueryCompiler)` in the root container is shadowed by the registration in the driver's child container.
- **Register after `super.resolve()`.** A registration made before it is overwritten.
- **A subclass is not registered under the parent's string.** Give it its own `@Injectable('<string>')`, or register it explicitly.
- **Keep constructor signatures.** Compilers are resolved with fixed arguments (the builder, sometimes the container first); a replacement must accept the same.
- **A statement subclass must override `clone()`**, or a cloned query turns it back into the parent class. `MsSqlInSetStatement.clone()` copies its injected `Quoter` by hand, because a clone does not go through the container. Subclasses of `SqlJoinStatement`, `SqlInStatement`, `SqlStartsWithStatement` and `SqlWhereStatement` need no override when they keep the parent's constructor arguments: their `clone()` constructs `this.constructor`.
- **The MSSQL compilers are not exported.** Extend the shared `Sql*` class and re-implement the T-SQL part, as the examples do.

## Best practices

- Combine the fixes a deployment needs in one subclass and register it under `orm-driver-mssql`, so every connection gets them.
- Name a per-connection subclass after its change (`orm-driver-mssql-reporting`).
- Assert a registration in a test: `expect(driver.Container.resolve(OrderByQueryCompiler, [builder])).to.be.instanceOf(MyOrderByCompiler)`.

## Patterns and antipatterns

```ts
// Don't: super.resolve() runs MsSqlOrmDriver's registrations last and overwrites yours
public resolve() {
  this.Container.register(SqlOrderByQueryCompiler).as(OrderByQueryCompiler);
  super.resolve();
}

// Do
public resolve() {
  super.resolve();
  this.Container.register(SqlOrderByQueryCompiler).as(OrderByQueryCompiler);
}
```

## Examples

### One production driver with several changes

A strict insert mapper, an application name in the server's session list and no `READ UNCOMMITTED`, for every MSSQL connection:

```ts sample
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { DbServerResponse, IsolationLevel, OrmException, ServerResponseMapper } from '@spinajs/orm';
import { MsSqlOrmDriver, MsSqlServerResponseMapper } from '@spinajs/orm-mssql';
import mssql from 'mssql';

export class StrictResponseMapper extends MsSqlServerResponseMapper {
  public read(data: any): DbServerResponse {
    const response = super.read(data);

    if (!Array.isArray(data) && response.RowsAffected === 0) {
      throw new OrmException('insert wrote no row');
    }

    return response;
  }
}

@Injectable('orm-driver-mssql-production')
@NewInstance()
export class ProductionMsSqlDriver extends MsSqlOrmDriver {
  public readonly SupportedIsolationLevels: IsolationLevel[] = ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];

  public resolve() {
    super.resolve();
    this.Container.register(StrictResponseMapper).as(ServerResponseMapper);
  }

  protected connectionConfig(): mssql.config {
    const config = super.connectionConfig();
    return { ...config, options: { ...config.options, appName: 'shop-api' } };
  }
}

DI.register(ProductionMsSqlDriver).as('orm-driver-mssql');
```

### Check the T-SQL a query compiles to, without a server

With `OfflineMsSqlDriver` above registered and a connection `{ Name: 'offline', Driver: 'orm-driver-mssql-offline', Database: 'shop' }`:

```ts sample
import { DI } from '@spinajs/di';
import { ICompilerOutput, Orm } from '@spinajs/orm';

export function compiledSearch(term: string): string {
  const driver = DI.get(Orm)!.Connections.get('offline')!;
  const query = driver.select().from('products').where('Name', 'like', `%${term}%`).orderBy('Name').take(10);

  // eg. SELECT ... FROM [products] as [#products#] WHERE ... ORDER BY [Name] ASC OFFSET ? ROWS FETCH NEXT ? ROWS ONLY
  return (query.toDB() as ICompilerOutput).expression!;
}
```

## Related

- [Extending an existing dialect](../orm-sql/08-extending-an-existing-dialect.md): the same pattern for every SQL driver.
- [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md#what-each-shipped-driver-registers): the token matrix across drivers.
- [`SqlDriver`](../orm-sql/01-sql-driver.md): the base contract and what it registers.
- [Architecture](../orm/12-architecture.md): where each token is resolved on the query path.
