# `SqlDriver`

`SqlDriver` is the abstract base of every SQL dialect driver. It implements `OrmDriver.execute()` (compile the builder, log it, time it, send it) on top of one method you write, `executeOnDb()`, and binds the dialect-neutral statements, compilers and converters into the connection's container. Extend it to add a database; extend a shipped driver to change one dialect.

## How it works

1. **Boot.** `Orm.createConnections()` resolves the class registered under the connection's `Driver` string (eg. `'orm-driver-sqlite'`) with the connection entry as the constructor argument. `OrmDriver`'s constructor merges it into `Options` over the defaults `{ AliasSeparator: '$', Driver: 'unknown', Name: 'orm-driver' }`.
2. **`resolve()`.** The DI container calls `resolve()` on the new driver (`OrmDriver` is a `SyncService`). `OrmDriver.resolve()` creates the `orm-driver-<Name>` logger and `this.Container`, a child of the root container, and registers the standard model and object converters. `SqlDriver.resolve()` then registers the classes in [What `SqlDriver.resolve()` registers](#what-sqldriverresolve-registers). Your driver's `resolve()` runs last and registers its dialect.
3. **Connect.** `Orm` calls `driver.connect()`, stores the driver under the connection name and starts its health check.
4. **Execute.** A builder awaited on this connection calls `SqlDriver.execute(builder)`:
   1. `builder.toDB()` compiles to one `ICompilerOutput` or an array (multi-statement DDL). See [Query compilers](02-query-compilers.md).
   2. `logQuery()` writes the SQL at `trace` to the connection's own `orm-driver-<Name>` logger.
   3. A `db.query` trace span is started, and `Perf.measure('orm.query', ...)` wraps `executeOnDb(expression, bindings, builder.QueryContext)`, labelled `driver` and `context`, with `sql` and `bindings` as fields. See [Query spans](../orm/13-observability-and-resilience.md#query-spans).
   4. An array is sent one `executeOnDb()` per entry, sequentially and in order; the first failure stops the rest.
5. **Result.** The promise resolves with what `executeOnDb()` returned for that `QueryContext` (rows or a status object). The builder hydrates models and runs after-hooks.

Errors: a throw while compiling (inside `toDB()`) or logging is logged at `error` with the model name and query context, then re-thrown. A rejected `executeOnDb()` promise is not logged here and rejects as the driver rejected it: `UniqueViolation`, `ConstraintViolation` or `OrmException`; see [Duplicate keys](../orm/17-sql-helpers.md#duplicate-keys).

## Configuration

`SqlDriver` reads no keys of its own. Connection keys (`Driver`, `Name`, `Host`, `Database`, `Pool`, `Resilience`, ...) belong to `OrmDriver`; see [Connections](../orm/01-connections.md).

To see every statement a connection sends, add a log rule for its logger:

```ts
export default {
  logger: {
    rules: [{ name: 'orm-driver-*', level: 'trace', target: 'Console' }],
  },
};
```

The SQL is the log message; bindings go to the structured `bindings` field only, so passwords and personal data stay out of plain console text.

## Services and extension points

### The contract

| Member | Declared by | You implement | Purpose |
| --- | --- | --- | --- |
| `executeOnDb(stmt, params, context)` | `SqlDriver` | always | Send one statement with `?` placeholders; shape the result by `QueryContext`. Reject a unique or primary-key violation with `UniqueViolation`, another constraint failure with `ConstraintViolation`, anything else with `OrmException`. |
| `connect()`, `disconnect()` | `OrmDriver` | always | Open and close the handle or pool. |
| `ping()` | `OrmDriver` | always | Liveness probe for the health check. |
| `supportedFeatures()` | `OrmDriver` | always | `{ events, insertReturning, concurrentTransactions?, nativeJson?, streaming?, upsertGuard?, upsertConflict?, sessionSettings?, tableIndexes?, tableForeignKeys?, foreignKeyEnforcement?, millisecondDateTimes? }`; see [Feature flags](07-adding-a-sql-dialect.md#feature-flags). |
| `tableInfo(name, schema?)` of a `CatalogReader` | `CatalogReader` (`@spinajs/orm`) | always, in a subclass registered `.as(CatalogReader)` in `resolve()` | Reflect a table into `IColumnDescriptor[]`, or `null` when it does not exist; callers read it with `driver.schema().tableInfo()`. |
| `_begin`, `_commit`, `_rollback`, `_savepoint`, `_releaseSavepoint`, `_rollbackToSavepoint`, `_dispose` | `OrmDriver` | always | Transaction primitives. |
| `resolve()` | `OrmDriver`, `SqlDriver` | always | Call `super.resolve()`, then register the dialect. |
| `SupportedIsolationLevels` | `OrmDriver` | when transactions take an isolation level | Empty by default: every explicit level is rejected. |
| `poolMetrics()`, `isTransportError()` | `OrmDriver` | optional | Pool gauges; which errors mean a lost connection, so that `Lifecycle.withReconnect()` retries outside a transaction. |
| `lockTableShared(table)` | a `Transactions` subclass, registered `.as(Transactions)` in `resolve()` | optional | Keeps other writers off a table until the transaction ends. Call `this.assertInTransaction('lockTableShared')` first. The base `Transactions` throws `NotSupported`. |
| `limitLockWait(seconds)` | the same subclass | when the engine can limit the wait of one transaction | Limits how long a statement waits for one lock, until the outermost transaction ends. Call `this.assertInTransaction('limitLockWait')` first. The base changes nothing. |
| `MaxBindings`, `MaxInsertRows` | `OrmDriver` | when the server has limits | Parameters per statement and rows per `VALUES` list; `InsertQueryBuilder` splits its rows to stay under them. Default `Infinity`. |
| `SqlExpressions` registration | `OrmDriver` registers the base | always | Register your subclass `.as(SqlExpressions)` in `resolve()`; the base throws `NotSupported` from every method. See [SQL helpers](../orm/17-sql-helpers.md#dialect-expressions). |
| `executeStreamOnDb(stmt, params, { batchSize })` | `SqlDriver` | when `streaming` is `true` | The rows of one statement as an async iterable, read from a cursor. The base throws `StreamNotSupported`. See [Streaming](#streaming). |
| `execute(builder)` | `SqlDriver` | no | Compile, log, measure, send. |
| `executeStream(builder, { batchSize })` | `SqlDriver` | no | Compile, log, trace and read through `executeStreamOnDb()`. |
| `executeStatement(builder, sql, bindings, labels, rawSql?)` | `SqlDriver` (protected) | no | Runs one compiled statement: the query log, the spans, the record slow-query capture reads. |
| `runExplain(prefix, sql, bindings, rawSql = true)` | `SqlDriver` (protected) | no; call it from your `explain()` | Runs `<prefix> <sql>` as a read outside the open transaction, for the plans of [slow-query capture](../orm/13-observability-and-resilience.md#slow-query-capture-in-a-driver-of-your-own). With `rawSql` it rejects anything but a single `SELECT` or `WITH` with `InvalidArgument`. |
| `logQuery(expression, bindings, builder)` | `SqlDriver` (protected) | optional | Override to log differently; it must never throw. |
| `ErrorContext` | `SqlDriver` (protected getter) | no; give it to the errors you throw | The `Host`, `User` and `Name` of the connection. `this.Options` holds the password, so it does not belong in an error. |
| `toDriverParams(params)` | `SqlDriver` (protected) | no; call it from `executeOnDb()` | Converts every `Date` and luxon `DateTime` in `params` with the connection's `DatetimeValueConverter`, so raw SQL binds datetimes the way model writes store them. Returns `params` unchanged (or `[]` for `undefined`) when there is no date. |

### What `executeOnDb()` returns

| `QueryContext` | Return | Read by |
| --- | --- | --- |
| `Select` | the row array | the select builder, hydration |
| `Insert` | `{ RowsAffected, LastInsertId, Returning: [] }` | `ServerResponseMapper.read()` |
| `InsertReturning` | rows, or `{ RowsAffected, LastInsertId, Returning: rows }` | `ServerResponseMapper.read()` |
| `Upsert` | rows (SQLite, PostgreSQL) or the insert status object (MySQL) | `ServerResponseMapper.read()` |
| `Update`, `Delete` | `{ RowsAffected }` | the update and delete builders |
| `Schema`, `Transaction` | anything; callers ignore it | |

The insert shape is a convention between your `executeOnDb()` and your `ServerResponseMapper`; only the mapper's `DbServerResponse` reaches the core.

### Streaming

`query.stream()` calls `driver.executeStream(builder, { batchSize })` when the driver can read from a cursor; see [Streams](../orm/20-streams.md). `SqlDriver.executeStream()`:

1. Throws `StreamNotSupported` unless `canStreamNatively()` is true: `supportedFeatures().streaming` is set, no transaction is in scope and no session settings apply. `stream()` asks first and pages by keyset otherwise.
2. Counts the stream as use of the connection until the loop ends, so a run-time connection with `idleCloseMs` is not closed under it.
3. Compiles and logs the statement like `execute()`, then yields the rows of `executeStreamOnDb(sql, bindings, { batchSize })`. The `orm.query` measurement covers the first read, which opens the cursor.
4. Closes the cursor when the loop ends early or fails. An error is logged at `error` and rejects the loop.

Your `executeStreamOnDb()` reads on a pooled connection of its own: it never runs inside a transaction. Convert the parameters with `toDriverParams()`, map errors, and release the connection in a `finally` block.

A client that pushes rows as events needs a buffer between the events and the loop. `RowQueue` is that buffer:

| Member | Use |
| --- | --- |
| `new RowQueue(source, highWaterMark)` | `source` is a `PausableSource`: anything with `pause()` and `resume()`. It is paused when `highWaterMark` rows wait and resumed when the loop has taken them all. |
| `push(row)` | Call for every row event. |
| `end()` | Call when the client reports the end of the result. |
| `fail(error)` | Call on an error event. The rows already buffered are still read, then the loop rejects with the first error. |
| `read()` | Async generator of the rows; return it from `executeStreamOnDb()` with `yield*`. |
| `finished` | `true` when the source ended without a failure, so its connection is idle and can go back to the pool. |
| `discard()` | Drops the buffered rows and those still arriving, and resolves when the source has ended. Use it when the loop stopped early and you keep the connection. |

```ts sample
import { PausableSource, RowQueue } from '@spinajs/orm-sql';

/** A client that pushes rows, like the mysql2 and tedious ones. */
interface PushingConnection extends PausableSource {
  query(sql: string, params: unknown[], events: { row(row: unknown): void; error(err: Error): void; end(): void }): void;
  release(): void;
  destroy(): void;
}

export async function* readRows(connection: PushingConnection, sql: string, params: unknown[], batchSize: number): AsyncGenerator<unknown> {
  const queue = new RowQueue(connection, batchSize);

  try {
    connection.query(sql, params, { row: (r) => queue.push(r), error: (e) => queue.fail(e), end: () => queue.end() });
    yield* queue.read();
  } finally {
    // a connection that still has rows to send must not go back to the pool
    if (queue.finished) {
      connection.release();
    } else {
      connection.destroy();
    }
  }
}
```

### What `SqlDriver.resolve()` registers

All in the driver's own `this.Container`, after `OrmDriver.resolve()` registered `StandardModelToSqlConverter`, `StandardObjectToSqlConverter`, `JsonValueConverter`, `UuidConverter`, `UniversalValueConverter`, `Int64ValueConverter`, `TableMigrationLock` (as `MigrationLock`) and the base `SqlExpressions`.

| Token | Implementation |
| --- | --- |
| `WhereStatement`, `WhereQueryStatement`, `LazyQueryStatement`, `ColumnCompareStatement` | `SqlWhereStatement`, `SqlWhereQueryStatement`, `SqlLazyQueryStatement`, `SqlColumnCompareStatement` |
| `InStatement`, `InQueryStatement`, `InSetStatement`, `StartsWithStatement` | `SqlInStatement`, `SqlInQueryStatement`, `SqlInSetStatement`, `SqlStartsWithStatement` |
| `ExistsQueryStatement`, `BetweenStatement`, `RawQueryStatement` | `SqlExistsQueryStatement`, `SqlBetweenStatement`, `SqlRawStatement` |
| `ExactlyStatement`, `ReadableDatetimeStatement` | `SqlExactlyStatement`, `SqlReadableDatetimeStatement` |
| `ColumnStatement`, `ColumnRawStatement`, `ColumnMethodStatement`, `ColumnConditionStatement` | `SqlColumnStatement`, `SqlColumnRawStatement`, `SqlColumnMethodStatement`, `SqlColumnConditionStatement` |
| `JoinStatement`, `GroupByStatement`, `WithRecursiveStatement` | `SqlJoinStatement`, `SqlGroupByStatement`, `SqlWithRecursiveStatement` |
| `DateWrapper`, `DateTimeWrapper`, `TextWrapper`, `NumberWrapper`, `LowerWrapper` | `SqlDateWrapper`, `SqlDateTimeWrapper`, `SqlTextWrapper`, `SqlNumberWrapper`, `SqlLowerWrapper` |
| `SelectQueryCompiler`, `InsertQueryCompiler`, `UpdateQueryCompiler`, `DeleteQueryCompiler` | `SqlSelectQueryCompiler`, `SqlInsertQueryCompiler`, `SqlUpdateQueryCompiler`, `SqlDeleteQueryCompiler` |
| `OrderByQueryCompiler`, `TableAliasCompiler` | `SqlOrderByQueryCompiler`, `SqlTableAliasCompiler` |
| `TableQueryCompiler`, `IndexQueryCompiler`, `ForeignKeyQueryCompiler` | `SqlTableQueryCompiler`, `SqlIndexQueryCompiler`, `SqlForeignKeyQueryCompiler` |
| `DropTableCompiler`, `DropViewCompiler`, `RawSchemaQueryCompiler` | `SqlDropTableQueryCompiler`, `SqlDropViewQueryCompiler`, `SqlRawSchemaQueryCompiler` |
| `CreateDatabaseCompiler`, `DropDatabaseCompiler` | `SqlCreateDatabaseQueryCompiler`, `SqlDropDatabaseQueryCompiler` |
| `DatetimeValueConverter`, `TimeValueConverter`, `BooleanValueConverter`, `SetValueConverter` | `SqlDatetimeValueConverter`, `SqlTimeValueConverter`, `SqlBooleanValueConverter`, `SqlSetConverter` |
| `ClockQueryBuilder` | `SqlClockQueryBuilder` |
| `SessionSettingsQueryCompiler`, `CreatePolicyCompiler`, `DropPolicyCompiler`, `RowSecurityCompiler` | `UnsupportedSessionSettingsCompiler`, `UnsupportedCreatePolicyCompiler`, `UnsupportedDropPolicyCompiler`, `UnsupportedRowSecurityCompiler` |
| `TableCloneQueryCompiler`, `EventQueryCompiler`, `DropEventQueryCompiler` | `UnsupportedTableCloneCompiler`, `UnsupportedEventQueryCompiler`, `UnsupportedDropEventQueryCompiler` |
| `SessionSettingStatement`, `RoleMembershipStatement`, `PolicyExistsStatement` | `UnsupportedSessionSettingStatement`, `UnsupportedRoleMembershipStatement`, `UnsupportedPolicyExistsStatement` |

The `Unsupported*` classes throw with the driver's name when they compile, so a tenant policy or setting is never dropped silently. The three for table clones and events throw `MethodNotImplemented`, and the MySQL driver replaces them; the other seven throw `NotSupported`, and the PostgreSQL driver replaces them.

**Not** registered, because no spelling is portable. Every driver registers these itself:

- `IdentifierQuoter`, `LiteralQuoter`, `ServerResponseMapper`, `CreateViewCompiler`.
- `CatalogReader`, `TableExistsCompiler`, `SchemaExistsCompiler`, `TablesInCompiler`, `TableKeyOperations`, `SchemaOperations`, and a `Transactions` subclass for table locks.
- `LimitQueryCompiler`, `OnDuplicateQueryCompiler`, `ColumnQueryCompiler`, `AlterColumnQueryCompiler`, `AlterTableQueryCompiler`, `TruncateTableQueryCompiler`, `DefaultValueBuilder`.
- `ClockQueryCompiler`: each engine reads its clock differently (`UTC_TIMESTAMP(3)` on MySQL, `SYSDATETIMEOFFSET()` on MSSQL), so each registers a compiler that returns the SQL of `now()`, `ago()` and the epoch read. `driver.clock()` builds the `SqlClockQueryBuilder` that `SqlDriver` registers; it validates the arguments and runs the compiled epoch read as one statement.

A driver that leaves one of these out makes that feature fail on first use rather than emit another dialect's SQL. The per-driver matrix is in [Adding a new SQL dialect](07-adding-a-sql-dialect.md#what-each-shipped-driver-registers).

## Important behaviour

- Every registration is per connection. Two connections on different dialects coexist in one process because each driver owns its own child container.
- A registration made after `super.resolve()` replaces the one `SqlDriver` made; one made before is replaced by it.
- `execute()` is synchronous up to the returned promise: only compile errors land in its `catch`. Map database errors in `executeOnDb()`. The shipped drivers throw `UniqueViolation` for a primary or unique key, `ConstraintViolation` (with `kind` `not_null`, `check`, `foreign_key` or `other`) for another constraint, and `OrmException` for anything else; see `mapSqliteError`, `mapMySqlError`, `mapMsSqlError` and `mapPostgresError` in the driver packages.
- `UniqueViolation` extends `ResourceDuplicated` from `@spinajs/exceptions`, not `OrmException`: a `catch` that tests `instanceof OrmException` does not see a duplicate key.
- A multi-row insert larger than the driver's `MaxBindings` or `MaxInsertRows` reaches `execute()` as several builders, one per statement. `InsertQueryBuilder.splitByDriverLimits()` cuts them, and the insert runs them in one transaction (or in the caller's), so they commit or roll back together.
- Multi-statement DDL (`ALTER TABLE` with several changes, table clone) is sent sequentially in compile order. Outside a transaction a pooled driver may still use a different connection per statement.
- `logQuery()` uses `this.Log?.trace(...)`: a driver used before `resolve()` has no logger and logs nothing instead of failing.
- `Perf.measure('orm.query')` shares the `perf` logger with other spans. Route query logs by `orm-driver-<Name>`, not by `perf`.
- The converters `SqlDriver` registers (`SqlDatetimeValueConverter`, `SqlBooleanValueConverter`, ...) are exported from `@spinajs/orm-sql`, together with `IsoDatetimeValueConverter`, which the MSSQL driver registers instead and the SQLite and PostgreSQL drivers extend. See [Value converters and default values](05-value-converters-and-defaults.md).

## Best practices

- Pass bindings to the database client as parameters; never interpolate them into `stmt`.
- Run `params` through `this.toDriverParams(params)` before sending, as every shipped driver does, so a `Date` bound in raw SQL compares equal to the stored column.
- Read the transaction context from `this.Transactions.Current` in `executeOnDb()`, so statements inside `driver.transaction()` use the transaction's connection.
- Wrap statements in `this.Lifecycle.withReconnect(...)` and reject a write that was sent and got no answer with `WriteOutcomeUnknown` from `@spinajs/orm`, as `MySqlOrmDriver` and `PostgresOrmDriver` do: `isRead(stmt, context)` tells a read from a write. `isRetryableError()` refuses to retry that error and any statement inside a transaction.
- Call `ping()` without `Lifecycle.withReconnect()`: the health check must see the failure, not a retry.

## Patterns and antipatterns

```ts
// Don't: overriding execute() bypasses logging, Perf spans and the array handling
public async execute(builder: Builder<any>) {
  const { expression, bindings } = builder.toDB() as ICompilerOutput;
  return this.client.query(expression!, bindings!);
}

// Do: implement executeOnDb() and let SqlDriver.execute() call it
public async executeOnDb(stmt: string, params: unknown[], context: QueryContext): Promise<unknown> {
  return this.Lifecycle.withReconnect(() => this.send(stmt, params, context));
}
```

```ts
// Don't: this skips the refusal inside a transaction, so one of its statements is replayed outside it
public isRetryableError(err: unknown): boolean {
  return super.isRetryableError(err) || errorCode(err) === 'ECONNABORTED';
}

// Do: isRetryableError() asks this only when a replay is safe
protected isTransportError(err: unknown): boolean {
  return super.isTransportError(err) || errorCode(err) === 'ECONNABORTED';
}
```

## Examples

### Log every statement with the model it came from

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { Builder } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

/** Logs every statement's SQL at debug level, tagged with the model it came from. */
@Injectable('orm-driver-sqlite-audited')
@NewInstance()
export class AuditedSqliteDriver extends SqliteOrmDriver {
  protected logQuery(expression: string, bindings: unknown[], builder: Builder<any>) {
    super.logQuery(expression, bindings, builder);
    this.Log?.debug({ model: builder.Model?.name, bindingCount: bindings?.length ?? 0 }, '%s', expression);
  }
}
```

### Create a unique index through the driver

```ts sample
import { OrmDriver } from '@spinajs/orm';

export async function addArchiveIndex(driver: OrmDriver): Promise<void> {
  await driver.index().unique().table('invoices').name('invoices_number_uq').columns(['Number']);
}
```

## Related

- [Query compilers](02-query-compilers.md): what `toDB()` runs.
- [Adding a new SQL dialect](07-adding-a-sql-dialect.md): a complete driver on top of `SqlDriver`.
- [Connections](../orm/01-connections.md): connection options, `ISupportedFeature`, driver tokens.
- [Transactions](../orm/08-transactions.md): how `driver.Transactions` calls the primitives.
- [Observability and resilience](../orm/13-observability-and-resilience.md): `Lifecycle.withReconnect()`, health checks, pool metrics.
