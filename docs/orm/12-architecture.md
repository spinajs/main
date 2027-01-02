# Architecture

`@spinajs/orm` contains no SQL. Builders collect statement objects, and both the statements and the compilers that join them into SQL are abstract classes resolved from the connection's own DI container. A dialect package binds concrete classes into that container, so two connections on different databases coexist in one process. Read this page to follow a query from a builder call to rows, or to change how a dialect writes SQL.

## How it works

1. **Driver boot.** `Orm.resolve()` resolves the class registered under each connection's `Driver` token, passing the connection entry. See [Connections](01-connections.md).
2. **Driver container.** `OrmDriver.resolve()` creates `driver.Container` as a child of the root container and registers `StandardModelToSqlConverter` as `ModelToSqlConverter`, `StandardObjectToSqlConverter` as `ObjectToSqlConverter`, `TableMigrationLock` as `MigrationLock`, plus `SqlExpressions`, `JsonValueConverter`, `UuidConverter`, `UniversalValueConverter` and `Int64ValueConverter`.
3. **Dialect bindings.** A dialect driver overrides `resolve()`, calls `super.resolve()`, then registers its implementations: `SqlDriver.resolve()` in `@spinajs/orm-sql` binds the generic SQL statements and compilers, and each dialect driver binds its overrides plus its `IdentifierQuoter`, `LiteralQuoter` and `ServerResponseMapper` (see the exceptions in [Services and extension points](#services-and-extension-points)). The container resolves the last registration of a token, so a registration made after `super.resolve()` wins.
4. **Builder creation.** `createQuery()` calls `DI.resolve('OrmConnection', [descriptor.Connection])` to get the model's driver and resolves the builder from `driver.Container` with `[driver, model]`. `OrmDriver.select()`, `insert()`, `update()`, `del()`, `schema()` and `index()` resolve from the same container. The builder keeps that container as `builder.Container`.
5. **Statement creation.** Each builder call resolves an abstract statement from `builder.Container`, eg. `container.resolve(WhereStatement, [column, operator, value, builder])`. The dialect's concrete class comes back. See [Query builder](05-query-builder.md).
6. **Execution.** `await builder` calls `Builder.execute()`, which runs query middlewares around `driver.execute(builder)`. `OrmDriver.execute()` is abstract; `SqlDriver.execute()` implements it.
7. **Compilation.** `SqlDriver.execute()` calls `builder.toDB()`. Each builder resolves its compiler token from its container with `[this]` and calls `compile()`, eg. `SelectQueryBuilder.toDB()` runs `validateSorts()` then `container.resolve(SelectQueryCompiler, [this]).compile()`.
8. **Clause assembly.** The dialect compiler builds every statement with `build()`, which returns `{ Statements, Bindings }`, and joins the fragments. It resolves sub-compilers from the container (`LimitQueryCompiler`, `OrderByQueryCompiler`, `TableAliasCompiler`, ...) and quotes identifiers through the injected `IdentifierQuoter`. The result is an `ICompilerOutput` (`expression`, `bindings`), or an array of them for multi-statement DDL.
9. **Sending.** `SqlDriver.execute()` calls `executeOnDb(expression, bindings, builder.QueryContext)` once per output, wrapped in `Perf.measure('orm.query', ...)`. `QueryContext` tells the driver whether to return rows or a status. Inside `driver.transaction()` the driver picks the transaction's connection from `driver.Transactions`, the service that owns the transaction lifecycle. See [Transactions](08-transactions.md).
10. **Results.** Back in the builder, the `afterQueryExecution` hooks run, then the result hooks of the builder's one middleware list (registered and attached, ordered by `order`): `afterQuery` in pipeline order, and for a model-bound select each row becomes a model through `modelCreation` (asked in reverse pipeline order) or the `__orm_model_factory__` DI factory, `hydrate()` and `takeSnapshot()`, then `afterHydration` of all middlewares in parallel. `asRaw()` skips the result hooks and hydration. See [Converters and hydration](04-converters-and-hydration.md) and [Relations](06-relations.md).
11. **Insert responses.** `Model.insert()`, `ModelBase.insert()`, the unit of work and the write capture resolve `ServerResponseMapper` from the builder's container and call `insertedKeys(response, insert)` for the primary keys of the inserted rows: one object per row, in insert order, or `undefined`. The default calls `read(response, pkNames)` to get a `DbServerResponse` (`RowsAffected`, `LastInsertId`, `Returning`), then projects the `RETURNING` rows to the key; without them it reports no keys (see [Primary key strategies](02-models.md#primary-key-strategies)). A connection package whose dialect reports keys another way overrides `insertedKeys` with its own rule: [MySQL](../orm-mysql/04-inserts-and-generated-keys.md), [MSSQL](../orm-mssql/04-inserts-and-upserts.md), [SQLite](../orm-sqlite/05-inserts-and-upserts.md). See [Unit of work](07-unit-of-work.md).

Errors: a missing driver registration throws `OrmException` at boot. A compiler, statement or quoter token with no registration resolves to the abstract class itself, so the first call of its abstract method throws a `TypeError`. `ServerResponseMapper` is a concrete class whose `read()` throws `MethodNotImplemented` naming the missing registration. A driver error rejects the builder's promise; a broken constraint rejects with `UniqueViolation` or `ConstraintViolation` (see [Model API](03-model-api.md#exceptions)), which each driver builds from its native error and carries as `inner`.

```mermaid
sequenceDiagram
  participant App
  participant Builder as SelectQueryBuilder
  participant C as driver.Container
  participant Driver as SqlDriver
  participant Compiler as SelectQueryCompiler
  participant Stmt as Statements
  participant DB as Database
  App->>Builder: Order.where('Status', 'paid')
  Builder->>C: resolve(WhereStatement, [...])
  C-->>Builder: SqlWhereStatement
  App->>Builder: await
  Builder->>Driver: execute(builder)
  Driver->>Builder: toDB()
  Builder->>C: resolve(SelectQueryCompiler, [builder])
  C-->>Builder: dialect compiler
  Builder->>Compiler: compile()
  Compiler->>Stmt: build()
  Stmt-->>Compiler: { Statements, Bindings }
  Compiler-->>Driver: { expression, bindings }
  Driver->>DB: executeOnDb(expression, bindings, QueryContext)
  DB-->>Driver: rows
  Driver-->>Builder: rows
  Builder-->>App: hydrated models
```

### Compiler tokens

Every token is an abstract class with `compile(): ICompilerOutput` (or `ICompilerOutput[]`), implementing `IQueryCompiler`. The constructor receives the builder.

| Token | Resolved by | Output |
| --- | --- | --- |
| `SelectQueryCompiler` | `SelectQueryBuilder.toDB()` | `ICompilerOutput` |
| `InsertQueryCompiler` | `InsertQueryBuilder.toDB()` | `ICompilerOutput` |
| `UpdateQueryCompiler` | `UpdateQueryBuilder.toDB()` | `ICompilerOutput` |
| `DeleteQueryCompiler` | `DeleteQueryBuilder.toDB()` | `ICompilerOutput` |
| `IndexQueryCompiler` | `IndexQueryBuilder.toDB()` | `ICompilerOutput` |
| `TableQueryCompiler` | `TableQueryBuilder.toDB()` | `ICompilerOutput` or `ICompilerOutput[]` |
| `AlterTableQueryCompiler` | `AlterTableQueryBuilder.toDB()` | `ICompilerOutput[]` |
| `TableCloneQueryCompiler` | `CloneTableQueryBuilder.toDB()` | `ICompilerOutput[]` |
| `TruncateTableQueryCompiler` | `TruncateTableQueryBuilder.toDB()` | `ICompilerOutput` |
| `TableExistsCompiler` | `TableExistsQueryBuilder.toDB()` | `ICompilerOutput` |
| `SchemaExistsCompiler`, `TablesInCompiler` | `SchemaExistsQueryBuilder.toDB()`, `TablesInQueryBuilder.toDB()` | `ICompilerOutput` |
| `DropTableCompiler`, `DropViewCompiler`, `CreateViewCompiler` | the matching schema builders | `ICompilerOutput` |
| `CreateDatabaseCompiler`, `DropDatabaseCompiler` | the matching schema builders | `ICompilerOutput` |
| `EventQueryCompiler`, `DropEventQueryCompiler` | the matching schema builders | `ICompilerOutput` |
| `CreatePolicyCompiler`, `DropPolicyCompiler`, `RowSecurityCompiler` | the matching schema builders; PostgreSQL and PGlite only | `ICompilerOutput` |
| `SessionSettingsQueryCompiler` | `SessionSettingsQueryBuilder.toDB()`, right after `BEGIN`; see [Session settings](34-session-settings.md) | `ICompilerOutput` |
| `RawSchemaQueryCompiler` | `RawSchemaQueryBuilder.toDB()` | `ICompilerOutput` |
| `LimitQueryCompiler` | the dialect's select and delete compilers | `ICompilerOutput` |
| `OrderByQueryCompiler` | the dialect's select compiler | `ICompilerOutput` |
| `OnDuplicateQueryCompiler` | the dialect's insert compiler, for an upsert | `ICompilerOutput` |
| `ColumnQueryCompiler`, `ForeignKeyQueryCompiler` | the dialect's table compilers | `ICompilerOutput` |
| `AlterColumnQueryCompiler` | the dialect's alter-table compiler | `ICompilerOutput` |

The per-clause interfaces `IColumnsCompiler`, `IWhereCompiler`, `IHavingCompiler`, `IJoinCompiler`, `ILimitCompiler`, `IGroupByCompiler` and `IRecursiveCompiler` describe the methods a dialect compiler mixes in. `ICompilerOutput.expression` and `bindings` are both nullable.

### Statement classes

Every statement extends `QueryStatement` (`IQueryStatement`): `TableAlias`, `Boolean` (the `AND` / `OR` connector before it), `OnJoin`, `RowFilter` (set by a query middleware on a condition every row of the statement meets; the recursive member of a CTE keeps it), `IsAggregate` (a condition on an aggregate column of the model: it belongs in `HAVING`), `build(): IQueryStatementResult` and `clone(parent?)`, a copy with every field of the statement. `IQueryStatementResult` is `{ Statements: string[]; Bindings: any[] }`.

| Abstract statement | Created by | Constructor arguments |
| --- | --- | --- |
| `WhereStatement` | `where(column, [operator,] value)`, `whereNull`, `whereNotNull`, `whereNot` | `column`, `operator`, `value`, owning `WhereBuilder` |
| `WhereQueryStatement` | `where(function () { ... })`, `whereNot(function () { ... })` | nested `WhereBuilder`, `not` (`true` for `whereNot`). `WhereQueryStatement.isGroup(statement)` recognizes one by a `Symbol.for` brand, also across two loaded copies of the ORM. |
| `ColumnCompareStatement` | `whereColumn(left, operator, right)` | `left`, `operator`, `right` (a column, a `Wrap`, an `OuterColumn` from `outer()` or a `ConcatExpression` from `concat()`), owning `WhereBuilder` |
| `RawQueryStatement` | `where(RawQuery)`, `where(boolean)` | `query`, `bindings` |
| `LazyQueryStatement` | `where(Lazy)` | `callback`, `context` |
| `InStatement` | `whereIn` / `whereNotIn` with an array | `column`, `values`, `not`, owning builder |
| `InQueryStatement` | `whereIn` / `whereNotIn` with a sub-select | `subQuery`, `column`, `not`, owning builder |
| `ExistsQueryStatement` | `whereExist` / `whereNotExists` | `subQuery`, `not` |
| `SelectQueryStatement` | base of the two above | `builder`, `tableAlias?` |
| `BetweenStatement` | `whereBetween` / `whereNotBetween` | `column`, `values`, `not`, `tableAlias`, `{ container, model? }?` (what converts the bounds) |
| `InSetStatement` | `whereInSet` / `whereNotInSet` | `column`, `values`, `not`, `tableAlias`, `model?` |
| `StartsWithStatement` | `whereStartsWith(column, prefix)` | `column`, `prefix`, `tableAlias`, `model?` |
| `ExactlyStatement` | `whereExactly(column, value)` | `column`, `value`, `tableAlias`, `model?` |
| `ReadableDatetimeStatement` | `whereReadableDatetime(column)` | `column`, `tableAlias`, `model?` |
| `SessionSettingStatement` | `whereSessionSetting`, `whereInSessionList`, `whereInSessionRecords`, `whereColumnIsSessionSetting` | `Setting`, `Match` (a `SessionSettingMatch`: `kind` is `'equals'`, `'list'`, `'records'` or `'column'`), owning builder |
| `RoleMembershipStatement` | `whereMemberOfRole(role)` | `Role`, owning builder |
| `PolicyExistsStatement` | `wherePolicyExists(table, filter)` | `Table`, `Filter` (a `PolicyFilter`: `permissive?`, `except?`), owning builder |
| `ColumnStatement` | `select(column)`, `columns()` | `column`, `alias`, `tableAlias`, column descriptor |
| `ColumnRawStatement` | `select(RawQuery)` | `RawQuery` |
| `ColumnMethodStatement` | `min`, `max`, `sum`, `avg`, `count` | `column`, `ColumnMethods`, `alias`, `tableAlias` |
| `ColumnConditionStatement` | `selectCondition(alias, fn)` | nested `WhereBuilder`, `alias`; compiles to `CASE WHEN <group> THEN 1 ELSE 0 END AS alias` |
| `JoinStatement` | `innerJoin`, `leftJoin`, ... | `IJoinStatementOptions` |
| `GroupByStatement` | `groupBy()` | `expression`, `tableAlias` |
| `WithRecursiveStatement` | `withRecursive()` | container, CTE name, query, `rcKeyName`, `pkName` |
| `WrapStatement`: `DateWrapper`, `DateTimeWrapper`, `TextWrapper`, `NumberWrapper`, `LowerWrapper` | `Wrapper.Date(column)`, `Wrapper.DateTime(column)`, `Wrapper.Text(column)`, `Wrapper.Number(column)`, `Wrapper.Lower(column)` | `value`, `tableAlias`; implements `wrap(): string` |

Statement implementations that qualify a column or resolve `outer()` use three exported helpers:

| Function | Returns |
| --- | --- |
| `queryOf(builder)` | The query a where-builder belongs to, walking up the parents of nested groups. |
| `qualifierOf(builder)` | What a column of `builder` is qualified with: its query's alias, else its table. Read at compile time, so it follows a later `setAlias()`. |
| `outerBuilder(builder, levels)` | The builder `outer(column, levels)` names, through each query's `CorrelationSource`. Throws `InvalidOperation` when the query is not a sub-query that many levels deep. |

Some statements expose what they hold, for a compiler or a middleware that inspects a query: `WhereStatement` has `Column`, `Operator` and `Value`; `ColumnStatement` has `Column`, `Alias`, `TableAlias`, `Descriptor` and `IsWildcard` (the column is `*`); `JoinStatement` has `Joined`, the table, alias and model it reads. `JoinStatement.nestUnder(ownerAlias, separator)` puts a join under the alias of the populated relation it belongs to, and `columnCopiesIn(copy)` maps the columns of a join to those of its clone; the select builder calls both. A `ConcatExpression` holds its `Parts`, each a `ConcatPart`: a string or number to bind, an `OuterColumn` or a `Wrap`. A `LikeLiteral` holds `Text` and `Match` (a `LikeMatch`: `'contains'`, `'startsWith'` or `'endsWith'`).

`mergeInsertResults(results)` folds the driver results of a split multi-row insert into one: rows concatenated in order, `RowsAffected` summed, the last `LastInsertId`.

`InSetStatement` carries the rules every dialect shares: a `null`, `undefined` or `SET_DELIMITER`-containing value throws `InvalidArgument`, per-value tests are OR-ed for a match and AND-ed as `NOT ...` for a negation, and an empty list compiles to `(1 = 0)` / `(1 = 1)`. `escapeLikeValue()` and `LIKE_ESCAPE_CHARACTER` serve its portable `LIKE` form in `@spinajs/orm-sql`.

### Quoting and aliases

| Class | Contract | Registered by core |
| --- | --- | --- |
| `IdentifierQuoter` | `quote(name)` quotes one identifier; `quoteQualified(name)` quotes each dot-separated part. | No. Every driver must register its own: without one, the statements and compilers of `@spinajs/orm-sql` throw a `TypeError` when the first query compiles. |
| `LiteralQuoter` | `quote(value)` writes a value as a SQL literal. Used where a statement takes no bindings: `CREATE VIEW`, `CREATE EVENT`, `CREATE POLICY`, MySQL's column definitions, and PostgreSQL's `rowSecurity().whenNoPolicyLeft()`. | No. |
| `TableAliasCompiler` | `compile(builder, table?)` renders `[database.]table [as alias]` for FROM, INSERT INTO, UPDATE, DELETE and DDL. `@Singleton`. | No. `SqlDriver` binds `SqlTableAliasCompiler`. |

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| Compiler tokens (`SelectQueryCompiler`, `OrderByQueryCompiler`, ...) | Turn a builder into SQL. | `Sql*Compiler` classes bound by `SqlDriver.resolve()`, plus dialect overrides. See [`@spinajs/orm-sql`](../orm-sql/README.md). | `this.Container.register(MyCompiler).as(Token)` in the driver's `resolve()`, after `super.resolve()`. |
| Statement classes (`WhereStatement`, `JoinStatement`, ...) | Build one SQL fragment with its bindings. | `Sql*Statement` classes bound by `SqlDriver.resolve()`, plus dialect overrides | Same. Implement `build()`. |
| `IdentifierQuoter` | Identifier quoting. | none; `BacktickIdentifierQuoter` (MySQL, SQLite), `BracketIdentifierQuoter` (MSSQL), `DoubleQuoteIdentifierQuoter` (PostgreSQL) | Register in the driver's `resolve()`. Resolve it from `driver.Container` to quote names in raw SQL. |
| `LiteralQuoter` | Literal values in statements that take no bindings, such as view, event and policy bodies. | none; `SqlLiteralQuoter` (SQLite), `MySqlLiteralQuoter`, `MsSqlLiteralQuoter`, `PostgresLiteralQuoter` | Register in the driver's `resolve()`. |
| `SqlExpressions` | SQL the dialects spell differently, for raw SQL: `castText`, `datetimeText`, `contains`, `equalsExactly`, `readableDatetime`, `concat`, `rowLock`. See [SQL helpers](17-sql-helpers.md#dialect-expressions). | Base class registered by `OrmDriver.resolve()`, every method throws `NotSupported`; `SqliteSqlExpressions`, `MySqlSqlExpressions`, `MsSqlSqlExpressions`, `PostgresSqlExpressions` | Subclass, register `.as(SqlExpressions)` in the driver's `resolve()`. |
| `TableAliasCompiler` | Table references. | `SqlTableAliasCompiler`; `MsSqlTableAliasCompiler`, `PostgresTableAliasCompiler` | Register in the driver's `resolve()`. |
| `ServerResponseMapper` | Normalizes a raw insert response to `DbServerResponse`, and reports the keys of the inserted rows with `insertedKeys(response, insert)`. | Base class `read()` throws `MethodNotImplemented`; `SqliteServerResponseMapper`, `MysqlServerResponseMapper`, `PostgresServerResponseMapper`, `MsSqlServerResponseMapper`. | Subclass, implement `read(response, pkNames?)`, override `insertedKeys()` when the dialect knows the keys another way (the protected `returnedKeys()` gives the keys of the `RETURNING` rows alone), register in the driver's `resolve()`. |
| `DefaultValueBuilder<T>` | Column defaults in DDL: `date()`, `dateTime()`, `value(val)`, `raw(query)`; fields `Query`, `Value`. Resolved by `ColumnQueryBuilder.default()`. | abstract; `SqlDefaultValueBuilder` (MySQL), `SqlLiteDefaultValueBuilder` (SQLite), `PostgresDefaultValueBuilder`, `MsSqlDefaultValueBuilder`. | Register in the driver's `resolve()`. See [Schema builder](09-schema-builder.md). |
| `ClockQueryBuilder` | The database clock: `now()` and `ago(amount, unit)` return a `ClockExpression` (a `RawQuery`), `epochMillis()` reads the database time. `driver.clock()` builds one per call from the driver's container; it validates the arguments and takes the SQL from `ClockQueryCompiler`. | the base refuses `epochMillis()` with `NotSupported`; `SqlClockQueryBuilder` (`@spinajs/orm-sql`, runs `epochMillis()`) | Subclass `SqlClockQueryBuilder` only to change how the read runs. |
| `ClockQueryCompiler` | The dialect SQL of the clock: `now()`, `ago(amount, unit)` and the `epochMillis()` statement. | the base refuses with `NotSupported`; `SqliteClockQueryCompiler`, `PostgresClockQueryCompiler`, `MySqlClockQueryCompiler` / `MySqlSessionClockQueryCompiler`, `MsSqlClockQueryCompiler` | Subclass the driver's compiler, override `now()`, `ago()` or `epochMillis()`, register it `.as(ClockQueryCompiler)` in `resolve()`. |
| `ModelToSqlConverter`, `ObjectToSqlConverter` | Model or object to column values for writes. | `StandardModelToSqlConverter`, `StandardObjectToSqlConverter` (SQLite overrides the model converter) | See [Converters and hydration](04-converters-and-hydration.md). |
| `OrmDriver` | Executes builders on one connection. | Dialect drivers | Extend a dialect driver or `SqlDriver`; register under a token named in `db.Connections[].Driver`. See [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md). |
| `ConnectionLifecycle` | The life of one connection: its `ConnectionState`, the effective pool and resilience settings, opening a run-time connection on first use, idle close, retire, the reconnect loop (`withReconnect()`), the health probe and pool-metric publishing. Reached as `driver.Lifecycle`; the engine facts stay on the driver (`connect()`, `disconnect()`, `ping()`, `poolMetrics()`, `isRetryableError()`). | `ConnectionLifecycle`, `@NewInstance()`, resolved from the driver's container with `[driver]` on first use; a driver built outside DI creates one directly | `this.Container.register(MyLifecycle).as(ConnectionLifecycle)` in the driver's `resolve()`, after `super.resolve()` and before anything reads `driver.Lifecycle`. See [Observability and resilience](13-observability-and-resilience.md). |
| `Transactions` | The transactions of one connection: begin, commit or rollback, savepoints, `afterCommit`, session settings, `lockTableShared()`, `limitLockWait()`, `schemaChange()`. `driver.transaction()` forwards to its `run()`. | `Transactions`, one per driver (`driver.Transactions`); `PostgresTransactions`, `MySqlTransactions`, `MsSqlTransactions`, `SqliteTransactions` | Extend the engine's class and register it `.as(Transactions)` after `super.resolve()`. The driver keeps the SQL primitives `_begin` ... `_dispose`. See [Transactions](08-transactions.md#services-and-extension-points). |

`ISupportedFeature` from `driver.supportedFeatures()` switches core behaviour: `insertReturning` gates `InsertQueryBuilder.returning()` and key read-back on insert, `concurrentTransactions: false` makes `transaction()` queue outermost transactions, `events` tells callers whether `EventQueryBuilder` compiles, `nativeJson` tells them whether `json()` columns have a JSON type or are text, and `sessionSettings` tells them whether the driver applies `SessionSettings` when a transaction begins. The driver's `MaxBindings` and `MaxInsertRows` make `InsertQueryBuilder` split a multi-row insert into several statements. See [Connections](01-connections.md).

### DI tokens

`@spinajs/orm` exports a typed token for each string key it uses in the container, so you can resolve or replace what is behind it:

| Token | Key | Resolves to |
| --- | --- | --- |
| `MODELS` | `__models__` | The classes `@Model` registered; read with `DI.getRegisteredTypes(MODELS.key)`. |
| `MIGRATIONS` | `__migrations__` | The classes `@Migration` registered. |
| `ORM_CONNECTION` | `OrmConnection` | The driver of a connection: `DI.resolve(ORM_CONNECTION, [name, ModelClass?])`, after the [`ConnectionRouter`](01-connections.md) routed it. `null` when no connection answers. |
| `ORM_MODEL_FACTORY` | `__orm_model_factory__` | A new model instance: `[ModelClass]`. |
| `ORM_DB_VALUE_CONVERTERS` | `__orm_db_value_converters__` | The map from a column's data type to its `ValueConverter` class. |
| `ORM_RELATION_HAS_MANY_FACTORY`, `ORM_RELATION_HAS_MANY_TO_MANY_FACTORY` | `__orm_relation_has_many_factory__`, `__orm_relation_has_many_to_many_factory__` | The class of a relation list: `[type]`. |

### Replacing a compiler

```ts sample
import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { ICompilerOutput, IdentifierQuoter, OrderByBuilder, OrderByQueryCompiler } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

/** Every ORDER BY column, with NULLs sorted last. */
@NewInstance()
export class NullsLastOrderByCompiler extends OrderByQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected builder: OrderByBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const terms = this.builder.getSorts().map((s) => {
      const column = `${s.tableAlias ? `${this.Quoter.quote(s.tableAlias)}.` : ''}${this.Quoter.quote(s.column)}`;
      return `${column} IS NULL, ${column} ${s.order}`;
    });

    return { expression: terms.length > 0 ? ` ORDER BY ${terms.join(', ')}` : '', bindings: [] };
  }
}

@Injectable('orm-driver-sqlite-nulls-last')
@NewInstance()
export class NullsLastSqliteDriver extends SqliteOrmDriver {
  public resolve() {
    super.resolve();

    // after super.resolve(): the last registration of a token wins
    this.Container.register(NullsLastOrderByCompiler).as(OrderByQueryCompiler);
  }
}
```

Point a connection at it with `Driver: 'orm-driver-sqlite-nulls-last'`. Other connections keep their own compilers.

An engine operation that needs catalog reads or several statements has no compiler: its builder overrides `_executeOnDriver()` and resolves the engine's executor from its container with `[driver]`, refusing with `NotSupported` when the engine registers none. `SchemaOperations` runs `schema().createSchema()`, `dropSchema()` and `schemaComment()`; `TableKeyOperations` runs `alterTable(t => t.dropUnique(...))`. A driver's `execute()` has no `instanceof` branch for them.

The catalog reads `schema().tableInfo()`, `tableIndexes()`, `tableForeignKeys()` and `foreignKeysEnforced()` resolve their executor, `CatalogReader`, from the `SchemaQueryBuilder` method itself, without a builder, so they pass no query middleware: `Orm` reads every model's table at boot, before a tenancy, RLS or capture middleware has a context, and the write capture reads indexes from inside an upsert's middleware chain, which a builder would enter again. The reader's statements still go through `executeOnDb()` and join the transaction in scope. The base `CatalogReader` refuses each read with `NotSupported`; each engine registers its subclass in `resolve()`.

## Important behaviour

- Registrations are per connection. `driver.Container.register(...)` changes only that connection; a registration in the root container is shadowed by any registration in a driver's child container.
- Query middlewares are the exception: builders resolve them from the root container, so they apply to every connection.
- The core resolves only the compilers listed against a builder's `toDB()`. Which sub-compilers run, and whether they are resolved or mixed in, is decided by the dialect's compilers.
- `toDB()` compiles without a database round trip and without running query middlewares. Statements created by `afterQueryCreation` are in the output; changes made in `beforeQueryExecution` are not.
- The select compiler in `@spinajs/orm-sql` compiles populated relations first, then JOIN, then WHERE; both may change table aliases, so the column list is built after them.
- A `LazyQueryStatement` or a sub-select statement builds a clone of its builder at compile time. The abstract statement classes copy every field in `clone(parent?)` and move the builder they read to `parent`; a statement class of your own overrides `clone()` only for a builder reference of its own.
- An array from `toDB()` (multi-statement DDL) is sent one `executeOnDb` per statement, each awaited before the next.
- No dialect is a fallback for another: `IdentifierQuoter`, `LiteralQuoter`, `ServerResponseMapper` and `TableExistsCompiler` have no default registration, so a missing one fails on first use instead of emitting another dialect's SQL. The exception is the text the core writes itself (for example relation conditions, the soft-delete filter of a junction, the update time of an upsert): without an `IdentifierQuoter` it gets backticks, for test drivers that compile no SQL. Do not rely on it in a real driver.
- `QueryContext.Transaction` is set by drivers for their own `BEGIN` / `COMMIT` statements, and by `SessionSettingsQueryBuilder`. No other builder uses it.
- `@spinajs/orm` has no runtime import cycle, and CI keeps it that way: dependency-cruiser's `no-circular` rule (`npm run deps`) plus `scripts/check-orm-cycles.mjs`, which fails when the known-violations baseline lists an orm cycle again. `SelectQueryBuilder.populate()` finds the relation classes through a registry that `relations.ts` fills when it loads, so import the package entry (`@spinajs/orm`), not single files of it.

## Best practices

- Override the narrowest token: replace `OrderByQueryCompiler` or one statement class rather than the whole `SelectQueryCompiler`.
- Extend the `@spinajs/orm-sql` class you replace when only a fragment differs, and keep its `clone()` behaviour.
- Quote identifiers in custom compilers and statements through an `@Autoinject(IdentifierQuoter)` property, never with hard-coded backticks.
- Resolve `IdentifierQuoter` from `driver.Container` when a migration or service writes raw SQL, as `@spinajs/users` and `@spinajs/authz-rbac` migrations do.
- Assert on `toDB()` output in dialect unit tests; keep server round trips for integration tests.

## Patterns and antipatterns

```ts
// Don't: the root container is shadowed by every driver's own registration,
// so this never reaches a query
DI.register(NullsLastOrderByCompiler).as(OrderByQueryCompiler);

// Do: register in the driver container, after the dialect's own bindings
public resolve() {
  super.resolve();
  this.Container.register(NullsLastOrderByCompiler).as(OrderByQueryCompiler);
}
```

```ts
// Don't: backticks are MySQL / SQLite only; MSSQL and PostgreSQL reject them
await driver.select().from('orders').where(RawQuery.create('`Status` = ?', ['paid']));

// Do: quote with the connection's own quoter
const q = driver.Container.resolve(IdentifierQuoter);
await driver.select().from('orders').where(RawQuery.create(`${q.quote('Status')} = ?`, ['paid']));
```

## Examples

### Inspect the SQL a model query compiles to

```ts sample
import { Connection, ICompilerOutput, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Status: string;

  public Total: number;
}

export function overdueInvoicesSql(): ICompilerOutput {
  const output = Invoice.where('Status', 'overdue').orderByDescending('Total').take(50).toDB();
  return Array.isArray(output) ? output[0] : output;
}
```

### Quote a column in a raw report query on any dialect

```ts sample
import { IdentifierQuoter, OrmDriver, RawQuery } from '@spinajs/orm';

interface UnpaidRow {
  CustomerId: number;
  Total: number;
}

export async function largeUnpaidOrders(driver: OrmDriver, threshold: number): Promise<UnpaidRow[]> {
  const q = driver.Container.resolve(IdentifierQuoter);

  return await driver
    .select<UnpaidRow[]>()
    .from('orders')
    .where('Status', 'unpaid')
    .where(RawQuery.create(`${q.quote('Total')} >= ?`, [threshold]));
}
```

## Related

- [Connections](01-connections.md): driver tokens, `OrmDriver` members, `ISupportedFeature`.
- [Query builder](05-query-builder.md): the builder API that creates the statements.
- [Converters and hydration](04-converters-and-hydration.md): value conversion in statements and row hydration after execution.
- [Relations](06-relations.md): relation compilation and relation middlewares.
- [Unit of work](07-unit-of-work.md): where `ServerResponseMapper` feeds key backfill.
- [Transactions](08-transactions.md): how `executeOnDb` finds the transaction's connection.
- [Schema builder](09-schema-builder.md): the DDL builders behind the schema compiler tokens.
- [`@spinajs/orm-sql`](../orm-sql/README.md): every concrete compiler and statement, `SqlDriver`, writing a driver.
- [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md): a new driver package on top of `SqlDriver`, from an empty class to a working connection.
- [Extending an existing dialect](../orm-sql/08-extending-an-existing-dialect.md): subclass a shipped driver and swap one compiler or statement for one connection.
- [Injecting your own builders](../orm-sql/09-injecting-your-own-builders.md): replace `SelectQueryBuilder` and the other builders through DI; `clone()` caveats.
- [Query compilers](../orm-sql/02-query-compilers.md): how a builder becomes SQL, every compiler token, writing and registering a compiler.
- [Statements](../orm-sql/03-statements.md): what a statement is, overriding one and adding a new one.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md), [`@spinajs/orm-pglite`](../orm-pglite/README.md): each dialect's overrides.
