# Adding a new SQL dialect

A new database gets its own driver package: a class that extends `SqlDriver`, sends statements through the database's Node client, and registers the compilers, statements and services that spell SQL the engine's way. This page walks from an empty class to a working connection, using `@spinajs/orm-sqlite`, `@spinajs/orm-mysql`, `@spinajs/orm-mssql` and `@spinajs/orm-postgres` as the reference.

## How it works

1. **Package.** Create `packages/orm-<dialect>/` depending on `@spinajs/orm`, `@spinajs/orm-sql`, `@spinajs/di`, `@spinajs/exceptions` and the database client. `src/index.ts` exports the driver and, as `orm-sqlite` and `orm-postgres` do, its compilers and statements (`export * from './compilers.js'`), so users can extend them.
2. **Empty class.** Declare `@Injectable('orm-driver-<dialect>') @NewInstance() export class <Dialect>OrmDriver extends SqlDriver`. The string is what `db.Connections[].Driver` names; `@NewInstance()` gives each connection its own driver.
3. **Connection.** Implement `connect()` (open the pool or handle, test it, `Lifecycle.setState(ConnectionState.Connected)`), `disconnect()` (`Lifecycle.stopHealthCheck()`, `Lifecycle.setState(ConnectionState.Disconnected)`, close) and `ping()`. Read connection keys from `this.Options` and pool sizes from `this.Lifecycle.resolvedPoolOptions()`.
4. **Sending.** Implement `executeOnDb(stmt, params, context)`:
   1. Convert datetimes among the bindings with `this.toDriverParams(params)`.
   2. Translate the `?` placeholders if the client needs another form (`$1` for `pg`, `@p0` for `mssql`).
   3. Use the transaction's connection when `this.Transactions.Current` holds one, otherwise acquire from the pool and report the wait with `Lifecycle.observeAcquireSeconds()`.
   4. Shape the result by `QueryContext` (see [`SqlDriver`](01-sql-driver.md#what-executeondb-returns)).
   5. Map errors: a primary or unique key failure to `UniqueViolation(message, { table, constraint, columns }, err)`, another constraint failure to `ConstraintViolation(message, kind, info, this.Options, stmt, params, err)`, anything else to `OrmException(message, this.Options, stmt, params, err)`. All three come from `@spinajs/orm`.
   6. Run the whole send through `this.Lifecycle.withReconnect(...)` so transport failures retry. A driver with the `sessionSettings` flag wraps that call in `this.Transactions.withSessionSettings(...)`, as PostgreSQL does.
5. **Dialect registrations.** In `resolve()`, call `super.resolve()`, then register every token `SqlDriver` leaves out and every shared class the engine cannot run. See [What to register](#what-to-register).
6. **Feature flags.** Implement `supportedFeatures()` and set `SupportedIsolationLevels`. They switch core behaviour; see [Feature flags](#feature-flags).
7. **Keys of inserted rows.** With `insertReturning: true` the ORM asks for the key columns with `RETURNING`, and the default `ServerResponseMapper.insertedKeys()` reads them from the returned rows. An engine without `RETURNING` must override `insertedKeys()` in its mapper: the default then reports no keys, so models keep an empty key after `insert()`, `save()` throws `OrmException` (`insert of <Model#key> returned no generated key ...`), and write observers get `unknownKeys: true`. See [Keys of inserted rows without RETURNING](#keys-of-inserted-rows-without-returning).
8. **Transactions.** Implement the seven primitives. The driver's `Transactions` service (what `transaction()` forwards to) calls them, keeps nesting depth, names savepoints `sp_1`, `sp_2`, ... and runs the callback in its `AsyncLocalStorage`. A table lock goes in a `Transactions` subclass registered `.as(Transactions)`.
9. **Schema reflection.** Subclass `CatalogReader` and implement `tableInfo(name, schema?)` in it; register it `.as(CatalogReader)` in `resolve()`. `Orm.reloadTableInfo()` calls it through `driver.schema().tableInfo()` for every model at boot to fill columns that have no decorator. Where the engine can, implement `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()` in the same reader and set their flags; see [Feature flags](#feature-flags).
10. **Raw SQL profile (optional).** Decorate the driver class with `@SqlDialect(profile)`: a `SqlDialectProfile` literal with the parser grammar, the placeholder form, the JavaScript type of each column family and the native types. [`spinajs doctor`](../compiler/doctor.md), the ESLint rule for raw SQL and [schema diff](../orm/19-schema-diff.md#native-types-come-from-the-driver) read it. `sqlDialectOf(driverClass)` returns it. The profile must be a literal the compiler can evaluate; see `POSTGRES_SQL_DIALECT` in `@spinajs/orm-postgres`.
11. **Use.** Import the package once so the decorator registers the class, and point a connection at it: `{ Driver: 'orm-driver-<dialect>', Name: 'main', Host: ..., Database: ... }`. `Orm` resolves the driver with that entry, `resolve()` runs, then `connect()`.

Errors on the way: `Orm` throws `OrmException('ORM connection driver <Driver> not registered')` when nothing is registered under the string, and wraps a failed resolve or connect in `OrmException`. A token you forgot to register fails when the feature is first used.

```mermaid
sequenceDiagram
  participant Orm
  participant D as YourOrmDriver
  participant C as driver.Container
  participant DB as Database client
  Orm->>D: DI resolve('orm-driver-x', [connection entry])
  D->>C: OrmDriver.resolve(): child container, converters
  D->>C: SqlDriver.resolve(): Sql* statements and compilers
  D->>C: your resolve(): quoters, mapper, dialect compilers
  Orm->>D: connect()
  D->>DB: open pool, test connection
  Orm->>D: reloadTableInfo(): schema().tableInfo(table), answered by your CatalogReader
  Note over Orm,DB: queries: execute(builder) -> toDB() -> executeOnDb(sql, bindings, context)
```

## What to implement

| Member | Contract | Reference |
| --- | --- | --- |
| `executeOnDb(stmt, params, context)` | Send one statement; return by `QueryContext`. | `PostgresOrmDriver._executeOnDbOnce()`: placeholders, pool or transaction connection, `mapPostgresError()` |
| `connect()`, `disconnect()` | Open, test, set state; stop health check, close. Run the session in UTC: SQL-side `now()` and datetime text follow the session zone. | `PostgresOrmDriver.poolConfig()` (`TimeZone=UTC`), `MySqlOrmDriver.pinSessionZone()` (`SET time_zone` from the `TimeZone` option) |
| `ping()` | `true` when a trivial query succeeds. Bypass `Lifecycle.withReconnect()`. | `MySqlOrmDriver.ping()`: `SELECT 1` through `_executeOnDbOnce()` |
| `supportedFeatures()` | An `ISupportedFeature`: `events` and `insertReturning`, and the optional flags of [Feature flags](#feature-flags) | all four drivers |
| Error mapping | `executeOnDb()` rejects with `UniqueViolation` (extends `ResourceDuplicated`) for a unique or primary-key violation only, `ConstraintViolation` with its `kind` (`not_null`, `check`, `foreign_key`, `other`) for another constraint, `OrmException` for the rest. Fill `table`, `constraint` and `columns` where the client reports them. | `mapPostgresError()` (`code` `23505`, the rest of class `23`), `mapMySqlError()` (`errno` `1062`), `mapMsSqlError()` (`number` `2627` / `2601`), `mapSqliteError()` (`UNIQUE constraint failed`) |
| `MaxBindings`, `MaxInsertRows` | The server's parameters per statement and rows per `VALUES` list, read by `InsertQueryBuilder.splitByDriverLimits()`, `insertChunked()` and `deleteChunked()`. | `MaxBindings`: SQLite `32766`, MySQL and PostgreSQL `65535`, MSSQL `2000`. `MaxInsertRows`: MSSQL `1000` |
| `lockTableShared(table)`, in a `Transactions` subclass registered `.as(Transactions)` | Keep other writers off `table` until the transaction ends. Start with `this.assertInTransaction('lockTableShared')`. | PostgreSQL `LOCK TABLE ... IN SHARE MODE`, MySQL `SELECT COUNT(*) ... FOR UPDATE`, MSSQL `SELECT COUNT(*) ... WITH (TABLOCK, HOLDLOCK)`, SQLite `DELETE FROM ... WHERE 0` |
| `SupportedIsolationLevels` | Levels the engine honours. | SQLite `['SERIALIZABLE']`, the others all four |
| `tableInfo(name, schema?)` of a `CatalogReader` | In your `CatalogReader` subclass, registered in `resolve()`: `IColumnDescriptor[]`, or `null` for a missing table. The base class refuses with `NotSupported`. `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()` are optional and need their flags. | `SqliteCatalogReader` (`PRAGMA table_info`), `MySqlCatalogReader` / `MsSqlCatalogReader` / `PostgresCatalogReader` (`information_schema`) |
| `_begin`, `_commit`, `_rollback`, `_dispose` | Open, end and release a transaction. | MySQL / PostgreSQL carry a pooled connection on the context |
| `_savepoint`, `_releaseSavepoint`, `_rollbackToSavepoint` | Savepoints by name. | MSSQL: `SAVE TRANSACTION`, no-op release |
| `poolMetrics()` | `{ Size, InUse, Waiting }`; must not throw. | `PostgresOrmDriver.poolMetrics()` |
| `isRetryableError(err)` | Which errors `Lifecycle.withReconnect()` retries; `false` inside a transaction. | `MySqlOrmDriver`, `PostgresOrmDriver` |
| `executeStreamOnDb(stmt, params, { batchSize })` | Optional: rows from a cursor, with the `streaming` flag. See [Streaming](01-sql-driver.md#streaming). | MySQL and MSSQL (`RowQueue` over row events), PostgreSQL (`pg-cursor`), SQLite (a stepped statement) |
| `explain(sql, bindings, rawSql?)` | Optional: the plan slow-query capture records, normalized to a `QueryPlan`. Send it with `this.runExplain('<EXPLAIN prefix>', sql, bindings, rawSql)`. | SQLite, MySQL, PostgreSQL |
| `resolve()` | `super.resolve()`, then the dialect registrations. | all four |

## What to register

Mandatory, because `SqlDriver` has no portable implementation:

| Token | Why | Shipped choices |
| --- | --- | --- |
| `IdentifierQuoter` | Every compiler and statement quotes through it. | `BacktickIdentifierQuoter` (`@spinajs/orm-sql`), `BracketIdentifierQuoter`, `DoubleQuoteIdentifierQuoter` |
| `LiteralQuoter` | View and event bodies. | `SqlLiteralQuoter` or a subclass |
| `SqlExpressions` | Stores and migrations that write raw SQL resolve it; the base `OrmDriver.resolve()` registers throws `NotSupported` from every method. | `SqliteSqlExpressions`, `MySqlSqlExpressions`, `MsSqlSqlExpressions`, `PostgresSqlExpressions`; see [SQL helpers](../orm/17-sql-helpers.md#dialect-expressions) |
| `ServerResponseMapper` | Turns your insert result into `DbServerResponse`. The base `read()` throws `MethodNotImplemented`. `insertedKeys(response, insert)` reports the keys of the inserted rows; the default reads your `RETURNING` rows and nothing else. Override it when your dialect knows the keys another way; without `RETURNING` you must (see [Keys of inserted rows without RETURNING](#keys-of-inserted-rows-without-returning)). | one per driver |
| `TableExistsCompiler` | Migrations and `createTableIfAbsent` ask it. | one per driver |
| `LimitQueryCompiler` | The select and delete compilers resolve it. | `SqlLimitQueryCompiler` or your own |
| `CreateViewCompiler` | `SqlCreateViewQueryCompiler` refuses every optional clause. | a subclass per driver; see [View compiler hooks](06-view-compiler-hooks.md) |
| `EventQueryCompiler`, `DropEventQueryCompiler` | Scheduled events. | `SqlEventQueryCompiler` (MySQL) or `UnsupportedEventQueryCompiler` / `UnsupportedDropEventQueryCompiler` |
| `ClockQueryCompiler` | The SQL of `driver.clock()`. Subclass it and return the engine's SQL from `now()`, `ago(amount, unit)` and `epochMillis()` (a statement that reads the column `ms`); the base refuses with `NotSupported`. | one per driver (`UTC_TIMESTAMP(3)`, `SYSDATETIMEOFFSET()`, ...) |
| `CatalogReader` | `driver.schema().tableInfo()` and the other catalog reads resolve it with `[driver]`; the base class refuses every read with `NotSupported`, so the boot table read fails without it. | `SqliteCatalogReader`, `MySqlCatalogReader`, `MsSqlCatalogReader`, `PostgresCatalogReader` |

Register when the engine supports the feature; leave out otherwise, so the feature fails instead of sending MySQL syntax:

| Token | Shared class | Note |
| --- | --- | --- |
| `OnDuplicateQueryCompiler` | `SqlOnDuplicateQueryCompiler` (`ON DUPLICATE KEY UPDATE`) | Write your own for `ON CONFLICT` or `MERGE`. |
| `ColumnQueryCompiler` | `SqlColumnQueryCompiler` | Needed by `createTable` and `alterTable`. Subclass for identity and type names. |
| `AlterTableQueryCompiler`, `AlterColumnQueryCompiler` | `SqlAlterTableQueryCompiler`, `SqlAlterColumnQueryCompiler` | Override `_add()` / `_modify()` / `_rename()` / `IsStandaloneStatement` on the column compiler and `_renameTable()` on the table compiler as needed; throw `NotSupported` for what the engine lacks. |
| `SchemaExistsCompiler`, `TablesInCompiler` | none | Your own: `schema().schemaExists()` and `tablesIn()`. |
| `TableKeyOperations` | none | Your own: `dropUnique(columns)` in `alterTable()`, which needs the key's name from the catalog. |
| `SchemaOperations` | none | Your own, when the engine has schemas: `createSchema()`, `dropSchema()`, `schemaComment()`. See [Schema builder](../orm/09-schema-builder.md). |
| `MigrationLock` | `TableMigrationLock` (`@spinajs/orm`, registered by `OrmDriver`) | Replace it when the engine has a session lock (`GET_LOCK`, `pg_advisory_lock`, `sp_getapplock`). |
| `SessionSettingsQueryCompiler`, `SessionSettingStatement`, `CreatePolicyCompiler`, `DropPolicyCompiler`, `RowSecurityCompiler`, `RoleMembershipStatement`, `PolicyExistsStatement` | the `Unsupported*` classes, registered by `SqlDriver` | Replace them when the engine has transaction-local settings and row level security. |
| `TruncateTableQueryCompiler` | `SqlTruncateTableQueryCompiler` | SQLite uses `DELETE FROM`. |
| `DefaultValueBuilder` | `SqlDefaultValueBuilder` | `CURRENT_DATE()` is MySQL. |
| `TableCloneQueryCompiler` | `SqlTableCloneQueryCompiler` | MySQL syntax (`CREATE TABLE ... LIKE`). |

Override shared registrations the engine cannot run: `InsertQueryCompiler` (`RETURNING`, `OUTPUT`, `INSERT IGNORE`), `OrderByQueryCompiler`, `TableAliasCompiler` (schema prefix), `CreateDatabaseCompiler` / `DropDatabaseCompiler`, `InSetStatement`, `JoinStatement`, `DatetimeValueConverter`, `TextWrapper` (when `TEXT` is no `CAST` target), `DateWrapper` and `DateTimeWrapper` (when the engine has no `DATE()` or `DATETIME()` function).

Override for speed or correctness when the engine allows it: `InStatement`, to bind a long `whereIn()` list as one parameter (`listExpression()`, `listBinding()`, `listThreshold`; see [Statements](03-statements.md#services-and-extension-points)), and `StartsWithStatement`, when the engine's `LIKE` has more wildcards than `%` and `_` (`pattern()`).

### What each shipped driver registers

On top of `SqlDriver.resolve()`. "shared" means the `@spinajs/orm-sql` class, claimed explicitly; "—" means not registered. `@spinajs/orm-pglite` extends the PostgreSQL driver and keeps its registrations, except `MigrationLock`: it uses the lock table.

| Token | SQLite | MySQL | MSSQL | PostgreSQL |
| --- | --- | --- | --- | --- |
| `IdentifierQuoter` | `BacktickIdentifierQuoter` | `BacktickIdentifierQuoter` | `BracketIdentifierQuoter` | `DoubleQuoteIdentifierQuoter` |
| `LiteralQuoter` | `SqlLiteralQuoter` | `MySqlLiteralQuoter` | `MsSqlLiteralQuoter` | `PostgresLiteralQuoter` |
| `ServerResponseMapper` | `SqliteServerResponseMapper` | `MysqlServerResponseMapper` | `MsSqlServerResponseMapper` | `PostgresServerResponseMapper` |
| `TableExistsCompiler` | `SqliteTableExistsCompiler` | `MySqlTableExistsCompiler` | `MsSqlTableExistsCompiler` | `PostgresTableExistsCompiler` |
| `SchemaExistsCompiler`, `TablesInCompiler` | `Sqlite*` | `MySql*` | `MsSql*` | `Postgres*` |
| `CatalogReader`, `TableKeyOperations`, `Transactions` | `Sqlite*` | `MySql*` | `MsSql*` | `Postgres*` |
| `SchemaOperations` | — | — | — | `PostgresSchemaOperations` |
| `MigrationLock` | (OrmDriver, lock table) | `MySqlMigrationLock` | `MsSqlMigrationLock` | `PostgresMigrationLock` |
| `LimitQueryCompiler` | `SqliteLimitQueryCompiler` | shared | `MsSqlLimitCompiler` (`OFFSET ? ROWS FETCH NEXT ? ROWS ONLY`) | `PostgresLimitQueryCompiler` |
| `InsertQueryCompiler` | `SqliteInsertQueryCompiler` | `MySqlInsertQueryCompiler` | `MsSqlInsertQueryCompiler` | `PostgresInsertQueryCompiler` |
| `OnDuplicateQueryCompiler` | `SqliteOnDuplicateQueryCompiler` | shared | `MsSqlOnDuplicateQueryCompiler` (`MERGE`) | `PostgresOnDuplicateQueryCompiler` |
| `ColumnQueryCompiler` | `SqliteColumnCompiler` | `MySqlColumnQueryCompiler` (`NULL` on a nullable `TIMESTAMP`) | `MsSqlColumnQueryCompiler` | `PostgresColumnQueryCompiler` |
| `AlterColumnQueryCompiler` | `SqliteAlterColumnQueryCompiler` | shared | `MsSqlAlterColumnQueryCompiler` | `PostgresAlterColumnQueryCompiler` |
| `AlterTableQueryCompiler` | shared | shared | `MsSqlAlterTableQueryCompiler` (`sp_rename`) | shared |
| `IndexQueryCompiler` | `SqliteIndexQueryCompiler` | (SqlDriver) | `MsSqlIndexQueryCompiler` | `PostgresIndexQueryCompiler` |
| `SqlExpressions` | `SqliteSqlExpressions` | `MySqlSqlExpressions` | `MsSqlSqlExpressions` | `PostgresSqlExpressions` |
| `TableQueryCompiler` | `SqliteTableQueryCompiler` | (SqlDriver) | `MsSqlTableQueryCompiler` | (SqlDriver) |
| `OrderByQueryCompiler` | `SqliteOrderByCompiler` | (SqlDriver) | `MsSqlOrderByCompiler` | (SqlDriver) |
| `SelectQueryCompiler` | (SqlDriver) | `MySqlSelectQueryCompiler` | `MsSqlSelectQueryCompiler` | (SqlDriver) |
| `DeleteQueryCompiler` | (SqlDriver) | (SqlDriver) | `MsSqlDeleteQueryCompiler` | (SqlDriver) |
| `TableAliasCompiler` | (SqlDriver) | (SqlDriver) | `MsSqlTableAliasCompiler` | `PostgresTableAliasCompiler` |
| `TruncateTableQueryCompiler` | `SqliteTruncateTableQueryCompiler` | shared | shared | shared |
| `TableCloneQueryCompiler` | `SqliteTableCloneQueryCompiler` (throws) | shared | `MsSqlTableCloneQueryCompiler` (throws) | `PostgresTableCloneQueryCompiler` (throws) |
| `EventQueryCompiler`, `DropEventQueryCompiler` | `Unsupported*` | shared | `Unsupported*` | `Unsupported*` |
| `CreateViewCompiler` | `SqliteCreateViewCompiler` | `MySqlCreateViewCompiler` | `MsSqlCreateViewCompiler` | `PostgresCreateViewCompiler` |
| `CreateDatabaseCompiler` | `SqliteCreateDatabaseQueryCompiler` (throws) | (SqlDriver) | `MsSqlCreateDatabaseQueryCompiler` | `PostgresCreateDatabaseQueryCompiler` |
| `DropDatabaseCompiler` | `SqliteDropDatabaseQueryCompiler` (throws) | (SqlDriver) | `MsSqlDropDatabaseQueryCompiler` | shared |
| `DefaultValueBuilder` | `SqlLiteDefaultValueBuilder` | `SqlDefaultValueBuilder` | `MsSqlDefaultValueBuilder` | `PostgresDefaultValueBuilder` |
| `DatetimeValueConverter` | `SqliteDatetimeValueConverter` | `MySqlDatetimeValueConverter` | `IsoDatetimeValueConverter` | `PostgresDatetimeValueConverter` |
| `ClockQueryCompiler` | `SqliteClockQueryCompiler` | `MySqlClockQueryCompiler`, `MySqlSessionClockQueryCompiler` when `TimeZone` is not UTC | `MsSqlClockQueryCompiler` | `PostgresClockQueryCompiler` |
| `InSetStatement` | `SqliteInSetStatement` | `MySqlInSetStatement` | `MsSqlInSetStatement` | (SqlDriver, portable `LIKE`) |
| `InStatement` | `SqliteInStatement` (`json_each(?)`) | (SqlDriver, expanded `IN`) | `MsSqlInStatement` (`OPENJSON(?)`, over 200 values) | `PostgresInStatement` (`= ANY(?)`) |
| `StartsWithStatement` | `SqliteStartsWithStatement` (`GLOB`, case-sensitive) | (SqlDriver) | `MsSqlStartsWithStatement` | (SqlDriver) |
| `TextWrapper` | (SqlDriver, `TEXT`) | `MySqlTextWrapper` (`CHAR`) | `MsSqlTextWrapper` (`NVARCHAR(4000)`) | (SqlDriver, `TEXT`) |
| `JoinStatement` | `SqlLiteJoinStatement` | (SqlDriver) | `MsSqlJoinStatement` | `PostgresJoinStatement` |
| `WhereStatement` | (SqlDriver) | (SqlDriver) | `MsSqlWhereStatement` | (SqlDriver) |
| `DateTimeWrapper` | (SqlDriver, `DATETIME()`) | `MySqlDateTimeWrapper` (`CAST(... AS DATETIME(6))`) | `MsSqlDateTimeWrapper` (`CAST(... AS DATETIMEOFFSET)`) | `PostgresDateTimeWrapper` (`CAST(... AS TIMESTAMP)`) |
| `DateWrapper` | (SqlDriver, `DATE()`) | (SqlDriver) | `MsSqlDateWrapper` (the UTC date) | (SqlDriver) |
| Session settings and row level security compilers and statements | (SqlDriver, throw) | (SqlDriver, throw) | (SqlDriver, throw) | `Postgres*` |
| Other | `SqliteModelToSqlConverter` as `ModelToSqlConverter` | | `MsSqlMigrationService` as `DefaultMigrationService` | `PostgresJsonValueConverter` as `JsonValueConverter` |

## Feature flags

| Member | Effect in the core | SQLite | MySQL | MSSQL | PostgreSQL |
| --- | --- | --- | --- | --- | --- |
| `insertReturning` | `true`: the ORM asks for primary keys with `RETURNING` and assigns them. `false`: `InsertQueryBuilder.returning()` throws `NotSupported`. | `true` | `false` | `false` | `true` |
| `events` | Whether `EventQueryBuilder` is supported. | `false` | `true` | `false` | `false` |
| `concurrentTransactions` | `false`: `transaction()` queues outermost transactions and runs them one at a time. Optional, defaults to `true`. | `false` | `true` | `true` | `true` |
| `nativeJson` | Whether the engine has a JSON column type; without it `json()` is stored as text. Migrations branch on it. Optional, defaults to `false`. | `false` | `true` | `false` | `true` |
| `streaming` | Whether `stream()` may read from a cursor through `executeStreamOnDb()`. Without it `stream()` pages by keyset. Optional, defaults to `false`. | with read handles in WAL mode | `true` | `true` | `true` |
| `upsertGuard` | Whether the `OnDuplicateQueryCompiler` honours `onDuplicate().whenSame()`; callers that depend on the guard refuse a driver without the flag. Optional, defaults to `false`. | `true` | `true` | `true` | `true` |
| `upsertConflict` | Which unique keys can turn an upsert into an update: `'target'` only the columns `onDuplicate()` names, `'anyUnique'` every unique key of the table. The write capture finds the rows of an upsert with it; unset, it checks both, and more upserts are reported as unknown. Optional. | `'target'` | `'anyUnique'` | not set | `'target'` |
| `millisecondDateTimes` | Whether the datetime columns the ORM creates keep milliseconds; without it callers compare instants to the second. Optional, defaults to `false`. | `true` | `true` | `false` | `true` |
| `sessionSettings` | Whether the driver applies `SessionSettings` after `BEGIN` through a `SessionSettingsQueryCompiler` it registers. Set it only together with that registration: features such as tenant row level security send no settings to a driver without it. Optional, defaults to `false`. | `false` | `false` | `false` | `true` |
| `tableIndexes`, `tableForeignKeys` | Whether the `CatalogReader` answers `schema().tableIndexes()` / `tableForeignKeys()`. Schema diff, the write capture and the migrations read them only where the flag is set. Optional, defaults to `false`. | `true` | `true` | `true` | `true` |
| `foreignKeyEnforcement` | Whether the `CatalogReader` answers `schema().foreignKeysEnforced()`. Schema diff reads it for `MIG006`. Optional, defaults to `false`. | `true` | `false` | `false` | `false` |
| `SupportedIsolationLevels` | `transaction(cb, { isolation })` rejects a level not listed. Empty rejects every explicit level. | `['SERIALIZABLE']` | all four | all four | all four |

PGlite answers like PostgreSQL, but with `concurrentTransactions: false`: it has one session.

Declare only what the engine guarantees: a `MaxBindings` above the engine's limit makes large inserts fail instead of splitting.

## Important behaviour

- Register after `super.resolve()`: the container returns the last registration of a token.
- Registrations live in `this.Container`, the driver's child container; other connections are unaffected.
- `executeOnDb()` must read `this.Transactions.Current`: inside `driver.transaction()` every statement, including those `driver.Transactions` sends for nested savepoints, must use the transaction's connection.
- `Lifecycle.withReconnect()` reconnects with `this.connect()` between attempts and backs off per `Resilience` options. Return `false` from `isRetryableError()` inside a transaction: the statement would be replayed outside it. Return `false` also for `WriteOutcomeUnknown`, and throw it for a write that was sent (`!isRead(stmt, context)`) and got no answer, because the server may have run it.
- `ITransactionContext.depth` is owned by the base class. A single-handle driver (SQLite) returns `{ depth: 0 }` from `_begin()` and declares `concurrentTransactions: false`, so the core never opens a second transaction on its handle.
- The reader's `tableInfo()` must fill `NativeType`: the orphan-policy resolver treats an empty `NativeType` as unknown and refuses to act on that column.
- The reader's `tableInfo()` must return `null` for a missing table, and never throw for one: `Orm.reloadTableInfo()` and the migration service read a missing table from the `null`, and `db.StrictTableCheck` turns it into the boot error.
- Placeholder translation sees the whole statement text, quoted literals included. `PostgresOrmDriver` and `MsSqlOrmDriver` rewrite only as many `?` as there are bindings; a `?` beyond that count stays as text.
- A multi-statement result is sent sequentially in compile order.

## Best practices

- Copy the shape of `PostgresOrmDriver`: it uses `toDriverParams()`, `Lifecycle.withReconnect()`, `isRetryableError()`, `poolMetrics()`, `Lifecycle.observeAcquireSeconds()`, `Lifecycle.setState()` and maps every error with `mapPostgresError()`.
- Export your error mapper (`mapPostgresError`, `mapMySqlError`, `mapMsSqlError`, `mapSqliteError` are exported) so tools that run raw client calls can map the same way.
- Claim a shared class explicitly (`register(SqlTruncateTableQueryCompiler).as(TruncateTableQueryCompiler)`) when its SQL is valid for your engine, and say so in a comment. Nothing is inherited by accident.
- Export your compilers and statements from the package entry so users can extend them. `@spinajs/orm-mssql` keeps most of its own internal, so those cannot be subclassed from outside.
- Assert `driver.Container.hasRegistered(...)` in a dialect test, for the tokens you register and the ones you leave out on purpose.

## Patterns and antipatterns

```ts
// Don't: forgetting the response mapper breaks every insert that reads its key
public resolve() {
  super.resolve();
  this.Container.register(AnsiIdentifierQuoter).as(IdentifierQuoter);
}

// Do: register the mapper with the rest of the mandatory set
public resolve() {
  super.resolve();
  this.Container.register(AnsiIdentifierQuoter).as(IdentifierQuoter);
  this.Container.register(AnsiServerResponseMapper).as(ServerResponseMapper);
  this.Container.register(AnsiTableExistsCompiler).as(TableExistsCompiler);
}
```

```ts
// Don't: always using the pool runs transaction statements outside the transaction
const connection = await this.Pool.acquire();

// Do
const tx = this.Transactions.Current as IAnsiTransactionContext | undefined;
const connection = tx?.connection ?? (await this.Pool.acquire());
```

## Examples

### A complete driver

`AnsiDb` stands for your engine: double-quoted identifiers, `$1` placeholders, `ON CONFLICT` upserts, `RETURNING`, identity columns, SQLSTATE error codes. `createPool()` stands for your database's Node client.

```ts sample
import { Container, Inject, Injectable, NewInstance } from '@spinajs/di';
import {
  CatalogReader,
  ColumnQueryBuilder,
  ColumnQueryCompiler,
  ConnectionState,
  ConstraintViolation,
  ClockQueryCompiler,
  CreateViewCompiler,
  DbServerResponse,
  DropEventQueryCompiler,
  EventQueryCompiler,
  IColumnDescriptor,
  ICompilerOutput,
  IdentifierQuoter,
  InsertQueryCompiler,
  IPoolMetrics,
  ISupportedFeature,
  IsolationLevel,
  ITransactionContext,
  ITransactionOptions,
  LimitBuilder,
  LimitQueryCompiler,
  LiteralQuoter,
  OnDuplicateQueryCompiler,
  OrmDriver,
  IDriverOptions,
  OrmException,
  QueryContext,
  RawQuery,
  ServerResponseMapper,
  SqlExpressions,
  TableExistsCompiler,
  TableExistsQueryBuilder,
  Transactions,
  TruncateTableQueryCompiler,
  UniqueViolation,
  WriteOutcomeUnknown,
} from '@spinajs/orm';
import type { IntervalUnit, RowLockMode, SqlFragment } from '@spinajs/orm';
import {
  SqlColumnQueryCompiler,
  SqlCreateViewQueryCompiler,
  SqlDriver,
  SqlInsertQueryCompiler,
  SqlLiteralQuoter,
  SqlOnDuplicateQueryCompiler,
  SqlTruncateTableQueryCompiler,
  UnsupportedDropEventQueryCompiler,
  UnsupportedEventQueryCompiler,
} from '@spinajs/orm-sql';

// ---- stand-in for the database's Node client ----------------------------------------------
interface AnsiResult {
  rows: Record<string, unknown>[];
  rowCount: number;
}
/** What the client rejects with: an SQLSTATE `code` and the names the server reported. */
interface AnsiError {
  code?: string;
  message?: string;
  table?: string;
  constraint?: string;
}
interface AnsiConnection {
  query(sql: string, params: unknown[]): Promise<AnsiResult>;
  release(): void;
}
interface AnsiPool {
  acquire(): Promise<AnsiConnection>;
  end(): Promise<void>;
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}
declare function createPool(config: { host?: string; port?: number; user?: string; password?: string; database?: string; min: number; max: number; idleTimeoutMillis: number; acquireTimeoutMillis: number }): AnsiPool;

// ---- dialect services -----------------------------------------------------------------------
@NewInstance()
export class AnsiIdentifierQuoter extends IdentifierQuoter {
  public quote(name: string): string {
    return '"' + String(name).replace(/"/g, '""') + '"';
  }
}

@NewInstance()
@Inject(Container)
export class AnsiLiteralQuoter extends SqlLiteralQuoter {
  protected quoteBoolean(value: boolean): string {
    return value ? 'TRUE' : 'FALSE';
  }
}

export class AnsiSqlExpressions extends SqlExpressions {
  public castText(expression: string): string {
    return `CAST(${expression} AS TEXT)`;
  }

  public datetimeText(expression: string): string {
    return `CAST(${expression} AS TEXT)`;
  }

  public contains(haystack: SqlFragment, needle: SqlFragment): SqlFragment {
    return { sql: `strpos(${haystack.sql}, ${needle.sql}) > 0`, bindings: [...haystack.bindings, ...needle.bindings] };
  }

  public equalsExactly(left: string, right: SqlFragment): SqlFragment {
    return { sql: `${left} = ${right.sql}`, bindings: [...right.bindings] };
  }

  public readableDatetime(expression: string): string {
    return `${expression} IS NOT NULL`;
  }

  public concat(...parts: string[]): string {
    return `(${parts.join(' || ')})`;
  }

  public rowLock(mode: RowLockMode): string {
    return mode === 'update' ? 'FOR UPDATE' : 'FOR SHARE';
  }
}

export class AnsiServerResponseMapper extends ServerResponseMapper {
  public read(data: any, pkNames?: string[]): DbServerResponse {
    const rows: Record<string, unknown>[] = Array.isArray(data) ? data : Array.isArray(data?.Returning) ? data.Returning : [];
    const last = rows[rows.length - 1];
    const key = pkNames?.length === 1 && last ? Number(last[pkNames[0]]) : NaN;

    return {
      RowsAffected: Array.isArray(data) ? data.length : data?.RowsAffected ?? 0,
      LastInsertId: Number.isFinite(key) ? key : 0,
      Returning: rows,
    };
  }
}

@NewInstance()
export class AnsiTableExistsCompiler extends TableExistsCompiler {
  constructor(protected builder: TableExistsQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      expression: 'SELECT table_name FROM information_schema.tables WHERE table_name = ? AND table_schema = current_schema() LIMIT 1',
      bindings: [this.builder.Table],
    };
  }
}

/** Bare OFFSET is valid here, so no stand-in LIMIT is needed. */
@NewInstance()
export class AnsiLimitQueryCompiler extends LimitQueryCompiler {
  constructor(protected builder: LimitBuilder<unknown>) {
    super();
  }

  public compile(): ICompilerOutput {
    const { limit, offset } = this.builder.getLimits();
    const bindings: unknown[] = [];
    let expression = '';

    if ((limit ?? 0) > 0) {
      expression += ' LIMIT ?';
      bindings.push(limit);
    }
    if ((offset ?? 0) > 0) {
      expression += ' OFFSET ?';
      bindings.push(offset);
    }

    return { expression, bindings };
  }
}

@NewInstance()
export class AnsiOnDuplicateQueryCompiler extends SqlOnDuplicateQueryCompiler {
  public compile() {
    const target = this._builder.getColumn().map((c: string) => this.Quoter.quote(c)).join(',');
    const updates = this._builder.getColumnsToUpdate();

    if (updates.length === 0) {
      return { expression: `ON CONFLICT (${target}) DO NOTHING`, bindings: [] };
    }

    return {
      expression: `ON CONFLICT (${target}) DO UPDATE SET ${updates.map((c: string | RawQuery) => (typeof c === 'string' ? `${this.Quoter.quote(c)} = EXCLUDED.${this.Quoter.quote(c)}` : c.Query)).join(',')}`,
      bindings: updates.flatMap((c: string | RawQuery) => (typeof c === 'string' ? [] : c.Bindings ?? [])),
    };
  }
}

@NewInstance()
@Inject(Container)
export class AnsiInsertQueryCompiler extends SqlInsertQueryCompiler {
  public compile() {
    const values = this.values();
    const upsert = this.upsort();
    const returning = this._builder.Returning.length > 0 && !this._builder.Update ? ` RETURNING ${this._builder.Returning.map((c: string) => (c === '*' ? '*' : this.Quoter.quote(c))).join(',')}` : '';

    return {
      expression: `${this.into()} ${this.columns()} ${values.data} ${upsert.expression}${returning}`.trim(),
      bindings: values.bindings.concat(upsert.bindings),
    };
  }

  /** An identity column takes DEFAULT, not NULL. */
  protected autoIncrementPlaceholder(): string {
    return 'DEFAULT';
  }
}

/** CURRENT_TIMESTAMP is the UTC instant only in a UTC session; a real driver sets the session zone when a connection opens. */
@NewInstance()
export class AnsiClockQueryCompiler extends ClockQueryCompiler {
  public now(): ICompilerOutput {
    return this.output('CURRENT_TIMESTAMP');
  }

  public ago(amount: number, unit: IntervalUnit): ICompilerOutput {
    return this.output(`(CURRENT_TIMESTAMP - INTERVAL '${amount} ${unit}')`);
  }

  public epochMillis(): ICompilerOutput {
    return this.output('SELECT CAST(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000 AS BIGINT) AS ms');
  }
}

@NewInstance()
export class AnsiColumnQueryCompiler extends SqlColumnQueryCompiler {
  constructor(builder: ColumnQueryBuilder) {
    super(builder);
    this._statementsMappings.autoincrement = () => 'GENERATED BY DEFAULT AS IDENTITY';
  }
}

@NewInstance()
@Inject(Container)
export class AnsiCreateViewCompiler extends SqlCreateViewQueryCompiler {
  protected Engine = 'ansidb';

  protected _replace(): string {
    return this.builder.Replace ? 'OR REPLACE' : '';
  }
}

// ---- the driver -----------------------------------------------------------------------------
export interface IAnsiTransactionContext extends ITransactionContext {
  connection: AnsiConnection;
}

/** `?` to `$1..$n`, rewriting only as many placeholders as there are bindings. */
export function toPositional(stmt: string, params: unknown[]): string {
  let i = 0;
  return stmt.replace(/\?/g, (match) => (i < params.length ? `$${++i}` : match));
}

/** SQLSTATE `23505` is a duplicate; the rest of class `23` is another constraint. */
export function mapAnsiError(err: unknown, driver: Partial<IDriverOptions>, query: string, bindings: unknown): Error {
  const native = err as AnsiError | undefined;
  const code = native?.code ?? '';
  const message = String(native?.message ?? err);
  const info = { table: native?.table, constraint: native?.constraint };

  if (code === '23505') {
    return new UniqueViolation(message, info, err);
  }

  if (code.startsWith('23')) {
    const kind = code === '23502' ? 'not_null' : code === '23503' ? 'foreign_key' : code === '23514' ? 'check' : 'other';
    return new ConstraintViolation(message, kind, info, driver, query, bindings, err);
  }

  return new OrmException('Error executing orm command', driver, query, bindings, err);
}

/** Answers `driver.schema().tableInfo()` from `information_schema`. */
@NewInstance()
export class AnsiCatalogReader extends CatalogReader<AnsiDbOrmDriver> {
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const rows = (await this.driver.executeOnDb(
      'SELECT column_name, data_type, is_nullable, column_default, is_identity FROM information_schema.columns WHERE table_name = ? AND table_schema = ? ORDER BY ordinal_position',
      [name, schema ?? 'public'],
      QueryContext.Select,
    )) as Record<string, string>[];

    if (rows.length === 0) {
      return null as unknown as IColumnDescriptor[];
    }

    return rows.map((r) => ({
      Name: r.column_name,
      Type: r.data_type,
      NativeType: r.data_type,
      MaxLength: -1,
      Comment: '',
      DefaultValue: r.column_default,
      Unsigned: false,
      Nullable: r.is_nullable === 'YES',
      PrimaryKey: false,
      AutoIncrement: r.is_identity === 'YES',
      Converter: null,
      Schema: schema ?? 'public',
      Unique: false,
      Uuid: false,
      Ignore: false,
      Aggregate: false,
      Virtual: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
    }) as IColumnDescriptor);
  }
}

export class AnsiTransactions extends Transactions {
  public async lockTableShared(table: string): Promise<void> {
    this.assertInTransaction('lockTableShared');
    await this.driver.schema().raw(`LOCK TABLE ${this.driver.Container.resolve(IdentifierQuoter).quoteQualified(table)} IN SHARE MODE`);
  }
}

@Injectable('orm-driver-ansidb')
@NewInstance()
export class AnsiDbOrmDriver extends SqlDriver {
  protected Pool: AnsiPool | null = null;

  public readonly SupportedIsolationLevels: IsolationLevel[] = ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE'];

  public readonly MaxBindings = 65535;

  public executeOnDb(stmt: string, params: unknown[], context: QueryContext): Promise<unknown> {
    const bound = this.toDriverParams(params);
    return this.Lifecycle.withReconnect(() => this.send(stmt, bound, context));
  }

  protected async send(stmt: string, params: unknown[], context: QueryContext): Promise<unknown> {
    const tx = this.Transactions.Current as IAnsiTransactionContext | undefined;
    let connection = tx?.connection;
    let release = false;

    try {
      if (!connection) {
        const started = process.hrtime.bigint();
        connection = await this.Pool!.acquire();
        this.Lifecycle.observeAcquireSeconds(Number(process.hrtime.bigint() - started) / 1e9);
        release = true;
      }

      const result = await connection.query(toPositional(stmt, params), params);

      switch (context) {
        case QueryContext.Update:
        case QueryContext.Delete:
          return { RowsAffected: result.rowCount };
        case QueryContext.Insert:
        case QueryContext.Upsert:
        case QueryContext.InsertReturning:
          return { RowsAffected: result.rowCount, LastInsertId: 0, Returning: result.rows };
        default:
          return result.rows;
      }
    } catch (err) {
      // the transport failed after the write was sent: the server may have run it
      if (release && !this.isRead(stmt, context) && super.isRetryableError(err)) {
        throw new WriteOutcomeUnknown(this.Options, stmt, params, err);
      }
      throw mapAnsiError(err, this.Options, stmt, params);
    } finally {
      if (release) {
        connection?.release();
      }
    }
  }

  public isRetryableError(err: unknown): boolean {
    if (this.Transactions.Current || err instanceof WriteOutcomeUnknown) {
      return false;
    }
    return super.isRetryableError(err);
  }

  public async connect(): Promise<OrmDriver> {
    const pool = this.Lifecycle.resolvedPoolOptions();
    this.Pool = createPool({
      host: this.Options.Host,
      port: this.Options.Port,
      user: this.Options.User,
      password: this.Options.Password,
      database: this.Options.Database,
      min: pool.Min,
      max: pool.Max,
      idleTimeoutMillis: pool.IdleTimeout,
      acquireTimeoutMillis: pool.AcquireTimeout,
    });

    try {
      (await this.Pool.acquire()).release();
    } catch (err) {
      await this.Pool.end().catch(() => undefined);
      this.Pool = null;
      throw err;
    }

    this.Lifecycle.setState(ConnectionState.Connected);
    return this;
  }

  public async disconnect(): Promise<OrmDriver> {
    this.Lifecycle.stopHealthCheck();
    this.Lifecycle.setState(ConnectionState.Disconnected);
    await this.Pool?.end();
    this.Pool = null;
    return this;
  }

  public async ping(): Promise<boolean> {
    try {
      await this.send('SELECT 1', [], QueryContext.Select);
      return true;
    } catch {
      return false;
    }
  }

  public poolMetrics(): IPoolMetrics {
    const total = this.Pool?.total ?? 0;
    return { Size: total, InUse: Math.max(total - (this.Pool?.idle ?? 0), 0), Waiting: this.Pool?.waiting ?? 0 };
  }

  public supportedFeatures(): ISupportedFeature {
    return { events: false, insertReturning: true, nativeJson: true };
  }

  public resolve() {
    super.resolve();

    // mandatory: no portable implementation exists
    this.Container.register(AnsiIdentifierQuoter).as(IdentifierQuoter);
    this.Container.register(AnsiLiteralQuoter).as(LiteralQuoter);
    this.Container.register(AnsiSqlExpressions).as(SqlExpressions);
    this.Container.register(AnsiServerResponseMapper).as(ServerResponseMapper);
    this.Container.register(AnsiCatalogReader).as(CatalogReader);
    this.Container.register(AnsiTableExistsCompiler).as(TableExistsCompiler);
    this.Container.register(AnsiLimitQueryCompiler).as(LimitQueryCompiler);
    this.Container.register(AnsiCreateViewCompiler).as(CreateViewCompiler);
    this.Container.register(AnsiClockQueryCompiler).as(ClockQueryCompiler);

    // dialect spelling
    this.Container.register(AnsiInsertQueryCompiler).as(InsertQueryCompiler);
    this.Container.register(AnsiOnDuplicateQueryCompiler).as(OnDuplicateQueryCompiler);
    this.Container.register(AnsiColumnQueryCompiler).as(ColumnQueryCompiler);

    // shared SQL that is valid here, claimed explicitly
    this.Container.register(SqlTruncateTableQueryCompiler).as(TruncateTableQueryCompiler);

    // no scheduler in this engine
    this.Container.register(UnsupportedEventQueryCompiler).as(EventQueryCompiler);
    this.Container.register(UnsupportedDropEventQueryCompiler).as(DropEventQueryCompiler);

    // the base Transactions throws NotSupported from lockTableShared()
    this.Container.register(AnsiTransactions).as(Transactions);
  }

  protected async _begin(options?: ITransactionOptions): Promise<ITransactionContext> {
    const connection = await this.Pool!.acquire();
    try {
      await connection.query('BEGIN', []);
      if (options?.isolation) {
        await connection.query(`SET TRANSACTION ISOLATION LEVEL ${options.isolation}`, []);
      }
      const ctx: IAnsiTransactionContext = { connection, depth: 0 };
      return ctx;
    } catch (err) {
      connection.release();
      throw err;
    }
  }

  protected async _commit(ctx: ITransactionContext): Promise<void> {
    await (ctx as IAnsiTransactionContext).connection.query('COMMIT', []);
  }

  protected async _rollback(ctx: ITransactionContext): Promise<void> {
    await (ctx as IAnsiTransactionContext).connection.query('ROLLBACK', []);
  }

  protected async _savepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await (ctx as IAnsiTransactionContext).connection.query(`SAVEPOINT ${new AnsiIdentifierQuoter().quote(name)}`, []);
  }

  protected async _releaseSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await (ctx as IAnsiTransactionContext).connection.query(`RELEASE SAVEPOINT ${new AnsiIdentifierQuoter().quote(name)}`, []);
  }

  protected async _rollbackToSavepoint(ctx: ITransactionContext, name: string): Promise<void> {
    await (ctx as IAnsiTransactionContext).connection.query(`ROLLBACK TO SAVEPOINT ${new AnsiIdentifierQuoter().quote(name)}`, []);
  }

  protected async _dispose(ctx: ITransactionContext): Promise<void> {
    (ctx as IAnsiTransactionContext).connection.release();
  }
}
```

Point a connection at it:

```ts
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [
      {
        Driver: 'orm-driver-ansidb',
        Name: 'main',
        Host: 'localhost',
        Port: 5433,
        User: 'app',
        Password: 'secret',
        Database: 'shop',
        Pool: { Min: 1, Max: 10 },
      },
    ],
  },
};
```

### Keys of inserted rows without RETURNING

The core takes no key from `LastInsertId`: what the counter of your engine means after an `INSERT IGNORE`, an upsert, a trigger or a multi-row statement is the dialect's to decide. Override `insertedKeys()` and report a key only where the response proves it; return `undefined` otherwise, never a partial list. This mapper keys one inserted row of a single-column identity key:

```ts sample
import { DbServerResponse, InsertQueryBuilder, ServerResponseMapper, extractModelDescriptor, pkColumns } from '@spinajs/orm';

export class CounterServerResponseMapper extends ServerResponseMapper {
  public read(data: any): DbServerResponse {
    return { RowsAffected: data?.RowsAffected ?? 0, LastInsertId: data?.LastInsertId ?? 0, Returning: [] };
  }

  public insertedKeys(response: unknown, insert: InsertQueryBuilder): Array<Record<string, unknown>> | undefined {
    const descriptor = insert.Model ? extractModelDescriptor(insert.Model) : undefined;
    const pk = descriptor ? pkColumns(descriptor) : [];
    const identity = pk.length === 1 && descriptor?.Columns.find((c) => c.Name === pk[0])?.AutoIncrement === true;
    const { RowsAffected, LastInsertId } = this.read(response);
    if (!identity || insert.Values.length !== 1 || insert.Update || RowsAffected !== 1) return undefined;
    return Number.isSafeInteger(LastInsertId) && LastInsertId > 0 ? [{ [pk[0]]: LastInsertId }] : undefined;
  }
}
```

An engine with `RETURNING` on some statements only starts with `this.returnedKeys(response, insert)`, the keys of the returned rows, and falls back to its own rule. The shipped rules: [MySQL](../orm-mysql/04-inserts-and-generated-keys.md) (walks a multi-row insert by the session's `auto_increment_increment`), [MSSQL](../orm-mssql/04-inserts-and-upserts.md) (`OUTPUT inserted.<key>` of one row, upserts included), [SQLite](../orm-sqlite/05-inserts-and-upserts.md) (`RETURNING`, else the rowid of one row).

### Test the dialect without a server

Resolve the driver directly with a connection entry and assert on `toDB()`; no `Orm`, no database. This is how the MySQL, MSSQL and PostgreSQL dialect suites run.

```ts sample
import { DI } from '@spinajs/di';
import { MethodNotImplemented } from '@spinajs/exceptions';
import { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { PostgresOrmDriver } from '@spinajs/orm-postgres';

export async function dialectChecks(): Promise<string[]> {
  const driver = await DI.resolve<OrmDriver>(PostgresOrmDriver, [{ Name: 'dialect-test', Driver: 'orm-driver-postgres' } as IDriverOptions]);
  const failures: string[] = [];

  const compiled = driver.select().from('users').where('id', 1).toDB();
  if (compiled.expression !== 'SELECT * FROM "users" WHERE "id" = ?') {
    failures.push(`select: ${compiled.expression}`);
  }

  // refused by name: MySQL's CREATE TABLE ... LIKE is not valid here
  try {
    driver.schema().cloneTable((clone) => clone.shallowClone('users', 'users_copy')).toDB();
    failures.push('a table clone should be refused');
  } catch (err) {
    if (!(err instanceof MethodNotImplemented)) failures.push(`table clone: ${String(err)}`);
  }

  DI.clearCache();
  return failures;
}
```

For tests that run whole model queries, subclass your driver, override `executeOnDb()` to record `{ stmt, params }` and return canned rows, register it under a test string (`DI.register(FakeAnsiDriver).as('ansidb')`), and resolve `Orm` with a configuration whose connection uses that string, as `orm-postgres/test/fixture.ts` does. Keep server tests in `test/integration/` behind a separate `npm run test:integration` script, so `npm test` needs no database.

## Related

- [`SqlDriver`](01-sql-driver.md): the base class, its `execute()` and its registrations.
- [Query compilers](02-query-compilers.md), [Statements](03-statements.md): what you register.
- [Identifier and literal quoting](04-identifier-and-literal-quoting.md): the two quoters every driver supplies.
- [View compiler hooks](06-view-compiler-hooks.md): the view compiler every driver supplies.
- [Connections](../orm/01-connections.md): connection options, `ISupportedFeature`.
- [Transactions](../orm/08-transactions.md): how the primitives are orchestrated.
- [Observability and resilience](../orm/13-observability-and-resilience.md): `Lifecycle.withReconnect()`, health check, pool metrics.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md): the reference drivers.
