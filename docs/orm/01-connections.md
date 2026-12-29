# Connections

`Orm` is the async service that boots the ORM: it opens every connection listed in `db.Connections`, binds each model to its connection and makes model static methods usable. It never migrates: through [`OrmMigrationGuard`](31-running-migrations.md#boot-check-diresolveorm) it checks that no migration is pending or failed, and refuses to boot while one is. Migrations run from `npx spinajs migrate-up`, a deploy step. Each connection is an `OrmDriver` instance supplied by a dialect package. Resolve `Orm` once at boot, before any model is queried.

## How it works

1. `DI.resolve(Orm)` constructs the `Orm` singleton and calls `Orm.resolve()`.
2. `Orm.resolve()` installs the registered [query extensions](16-scopes-and-builder-extensions.md#query-extensions), then reads `db.Connections` from `Configuration`. For each entry, in order:
   1. It checks that a class is registered in DI under the token in `Driver`. If not, it throws `OrmException` (`ORM connection driver <Driver> not registered`).
   2. It resolves the driver with the entry as constructor argument. The `OrmDriver` constructor merges the entry over its defaults, and `OrmDriver.resolve()` creates the driver's own child DI container and logger (`orm-driver-<Name>`). A resolve failure throws `OrmException` with the original error as `inner`.
   3. It calls `driver.connect()`. On failure it calls `driver.disconnect()` to release resources, then throws `OrmException` (`Failed to connect to database for connection <Name> ...`) with the original error as `inner`.
   4. It stores the driver in `Orm.Connections` under `Name` and calls `driver.Lifecycle.startHealthCheck()` (see [Observability and resilience](13-observability-and-resilience.md)).
   5. It opens the entry's `Replicas` as drivers named `<Name>:replica:<n>` and stores them in `Orm.Replicas`. A replica that is unreachable only logs a warning. A replica that names another `Driver` throws `OrmException`. See [Read replicas](24-read-replicas.md).
3. If `db.DefaultConnection` is set, the named driver is also stored under `default`. An unknown name throws `InvalidOperation`.
4. Every entry of `db.Aliases` stores an existing driver under an extra name. An alias whose target is not in `Orm.Connections` is skipped with a warning; its models then behave as models on an unknown connection (step 9), and its migrations are skipped.
5. `Orm` registers the `OrmConnection` factory in DI under the `ORM_CONNECTION` token: `DI.resolve(ORM_CONNECTION, [name, model?])` returns the driver the connection router picks for `name`, or `null`.
6. `Orm` discovers migrations (see [Migrations](10-migrations.md)) and registers every class decorated with `@Model` into `Orm.Models`.
7. `Orm` registers the default value converters.
8. `Orm` resolves `OrmMigrationGuard` from its container. Unless the guard was resolved disabled first (`resolveMigrationTool()`), it runs `check(orm)`: a configuration that still sets `Migration.OnStartup` fails with `OrmException`, and a pending or failed migration on a connection whose check mode is `'fail'` fails with `PendingMigrationsException`; `'warn'` only logs it (see [Boot check](31-running-migrations.md#boot-check-diresolveorm)). A failure makes `Orm.resolve()` dispose its connections and rethrow. Nothing is applied.
9. `Orm` reads the table info of every model, once: it binds each model to the driver named by its `@Connection`, reads the table's columns with `driver.schema().tableInfo()` and sets the model's columns to its decorator columns merged with what the table holds. A model whose connection is not in `Orm.Connections` is skipped with a warning. A model whose table is missing (`tableInfo()` answers `null`) keeps only its decorator columns and is recorded as missing. Until a later `reloadTableInfo()` finds its table, a write that builds its columns from the model (static, instance or bulk `insert`, `update()`, `insertOrUpdate()`, `save()`, `archive()`; for a junction model, a many-to-many link with junction data through `save()`, and `update()` / `sync()` of the relation list) throws `OrmException`: `model <Model>: table <table> on connection <connection> was missing when the Orm read it, so the model knows only its declared columns; create or attach the table, then call orm.reloadTableInfo()`. The static `update()` and `destroy()` builders name their own columns and still run. A read still hydrates every column the row returns, and `dehydrate()` and `toJSON()` hand them back unconverted, not only the declared ones, except `@Hidden()` ones. Under `db.Models.Source = 'manifest'` the manifest lists every column, so nothing is refused. On any connection, `db.StrictTableCheck` on makes `Orm.resolve()` dispose its connections and throw one `OrmException` naming every such model; off, each is logged as a warning. With the guard disabled (`resolveMigrationTool()`), the check is skipped and one warning lists every missing table (`<n> model tables do not exist yet; the migrations this tool runs may create them: model <Model>: table <table> on connection <name>; ...`): a migration tool boots before the tables exist. An application boot with the check off logs one warning per missing table instead.
10. `Orm` wires relation targets (an unknown target model throws `OrmException`) and installs the model static methods.
11. `Orm` resolves the registered [`QueryResultCache`](27-query-result-cache.md), if there is one. The `Orm` is then cached.

```mermaid
sequenceDiagram
  participant App
  participant Orm
  participant Configuration
  participant Driver as OrmDriver
  participant G as OrmMigrationGuard
  App->>Orm: DI.resolve(Orm)
  Orm->>Configuration: get('db.Connections')
  loop each connection entry
    Orm->>Driver: Container.resolve(entry.Driver, [entry])
    Orm->>Driver: connect()
    Orm->>Driver: Lifecycle.startHealthCheck()
  end
  Orm->>Configuration: get('db.DefaultConnection'), get('db.Aliases')
  Orm->>G: check(orm): pending or FAILED migrations (read-only)
  Orm->>Driver: schema().tableInfo(table) per model
  Orm-->>App: resolved Orm
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Connection(name)` | Model class | `name: string`: a connection `Name`, an alias from `db.Aliases`, or `default` | Sets the model descriptor's `Connection`. `Orm` binds the model to the driver stored under that name. |

`@Connection` and `@Model` write to the same descriptor, so their order on the class does not matter. See [Models](02-models.md) for `@Model` and the column decorators.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections` | `IDriverOptions[]` | `[]` | | Connections opened by `Orm`, in array order. |
| `db.Connections[].Name` | `string` | required | unique name | Key in `Orm.Connections`, target of `@Connection`, `connection` label of the pool metrics. |
| `db.Connections[].Driver` | `string` | required | DI token of a driver: `orm-driver-sqlite`, `orm-driver-mysql`, `orm-driver-mysql-ssh`, `orm-driver-mssql`, `orm-driver-postgres`, `orm-driver-pglite` | Driver class resolved for this connection. |
| `db.Connections[].Host` | `string` | | | Database host. |
| `db.Connections[].Port` | `number` | | | Database port. |
| `db.Connections[].User` | `string` | | | Database user. |
| `db.Connections[].Password` | `string` | | | Database password. Never written to the `Orm` log. |
| `db.Connections[].Database` | `string` | | | Database name. Also passed as schema to `schema().tableInfo()`. |
| `db.Connections[].Filename` | `string` | | | Database file, for SQLite. |
| `db.Connections[].ForeignKeys` | `boolean` | `false` | | Enforces foreign keys. Read by `orm-driver-sqlite`; see [SQLite connection](../orm-sqlite/01-connection.md#configuration). |
| `db.Connections[].Encoding` | `string` | | | Connection encoding, eg. `utf8mb4`. |
| `db.Connections[].TimeZone` | `string` | `UTC` | `UTC`, `SYSTEM`, an offset such as `+02:00` | Session time zone of the connection's datetimes. Read by `orm-driver-mysql`; see [MySQL connection](../orm-mysql/01-mysql-driver.md#dates-and-time-zone). |
| `db.Connections[].Options` | `any` | | | Driver-specific options. See the driver's configuration page. |
| `db.Connections[].SSH.Host` | `string` | | | SSH tunnel host. Read by `orm-driver-mysql-ssh`. |
| `db.Connections[].SSH.Port` | `number` | | | SSH tunnel port. |
| `db.Connections[].SSH.User` | `string` | | | SSH user. |
| `db.Connections[].SSH.PrivateKey` | `string` | | file path | Path to the SSH private key. |
| `db.Connections[].SSH.HostFingerprint` | `string` | unset | `SHA256:...` | The only host key of the SSH host to accept. Unset, every key is accepted with a warning. |
| `db.Connections[].AliasSeparator` | `string` | `$` (`#` for MSSQL) | | Character that wraps auto-generated table aliases, eg. `` `$users$` ``. |
| `db.Connections[].DefaultConnection` | `boolean` | `false` | | Not read by `Orm`. Use `db.DefaultConnection`. |
| `db.Connections[].SharedServer` | `string` | unset | any name | Connections with the same value and the same `Driver` are databases on one server under one login. A `save()` rooted on one of them writes the rows of the others in its own transaction, with each table qualified by its `Database`. See [Unit of work](07-unit-of-work.md). |
| `db.Connections[].Replicas` | `Partial<IDriverOptions>[]` | unset | | Read-only copies of this connection, each merged over its options. See [Read replicas](24-read-replicas.md). |
| `db.Connections[].ReadPreference` | `string` | `'replica'` | `'primary'`, `'replica'` | Where model selects run when the connection has replicas. |
| `db.Connections[].StickyPrimary` | `string` | `'context'` | `'context'`, `'off'` | `'context'`: after a write, the selects of the same read-your-writes scope read the primary. |
| `db.Connections[].Pool.Min` | `number` | `0` | `>= 0` | Connections kept open when idle. |
| `db.Connections[].Pool.Max` | `number` | `10` | `>= 1` | Maximum concurrent connections. For SQLite it sizes the read-only handle pool. |
| `db.Connections[].Pool.IdleTimeout` | `number` | `30000` | ms | Idle time before a pooled connection is closed. |
| `db.Connections[].Pool.AcquireTimeout` | `number` | `10000` | ms | Wait for a free connection before failing. |
| `db.Connections[].Resilience.*` | `IConnectionResilienceOptions` | see [Observability and resilience](13-observability-and-resilience.md#configuration) | | Health probe and reconnect settings. |
| `db.Connections[].Migration.Check` | `'fail' \| 'warn' \| 'off'` | unset (`db.MigrationCheck`) | `'fail'`, `'warn'`, `'off'` | What the boot check does with a pending or failed migration on this connection. |
| `db.Connections[].Migration.Table` | `string` | `spinajs_migration` | | Migration tracking table. |
| `db.Connections[].Migration.Service` | `string` | `DefaultMigrationService` | DI token | `OrmMigrationService` implementation for this connection. |
| `db.Connections[].Migration.Transaction.Mode` | `MigrationTransactionMode` | `None` | `None`, `PerMigration`, `PerRun` | Transaction wrapping of a migration run. |
| `db.Connections[].Migration.Lock.Enabled` | `boolean` | `true` | | Concurrency guard for migration runs. |
| `db.Connections[].Migration.Lock.Timeout` | `number` | `30000` | ms | Wait for the migration lock before failing. A session lock waits up to 10.5 s longer for a lock-table row it found unrefreshed; against a live holder that lost its session but still refreshes the row, it fails at that holder's next refresh, up to 5 s past the timeout. |
| `db.Connections[].Migration.Lock.StaleAfter` | `number` | `600000` | ms | Age after which a held lock-table row is stolen. Applies to rows not written under this run's own session lock; such a row is taken over once it goes 10 s unrefreshed instead, whatever its age. Also sets a session lock's row refresh (`StaleAfter / 3`, at most 5 s) and session keep-alive (`StaleAfter / 3`, at most 30 s). |
| `db.Connections[].Migration.Lock.Mode` | `string` | `'auto'` | `'auto'`, `'table'` | `'auto'` uses the driver's own lock. `'table'` forces the lock-table row, for a pooler that does not keep a session. See [Running migrations](31-running-migrations.md#locking). |
| `db.DefaultConnection` | `string` | unset | a connection `Name` | Stores that driver under the extra name `default`. |
| `db.Aliases` | `Record<string, string>` | `{}` | alias → connection `Name` | Stores an existing driver under extra names. |
| `db.MigrationCheck` | `'fail' \| 'warn' \| 'off'` | `'fail'` | `'fail'`, `'warn'`, `'off'` | `'fail'` rejects `Orm.resolve()` with `PendingMigrationsException` while a migration is pending or failed, `'warn'` logs it and boots, `'off'` reads nothing. See [Migrations: configuration](10-migrations.md#configuration). |
| `db.Transaction.TurnWarnMs` | `number` (ms) | `30000` | `0` (off), 1 to 2 147 483 647 | How long statements or savepoints may wait for a savepoint that holds its level's turn before the driver logs one warning. The clock starts when the first of them begins to wait, not when the savepoint took the turn; the warning's `heldMs` is that wait. See [Transactions](08-transactions.md#important-behaviour). |
| `db.StrictTableCheck` | `boolean` | `true` | `true`, `false` | Fail `Orm.resolve()`, after the boot check, when a registered model on a configured connection has no table, under every `MigrationCheck` mode. A missing manifest column (`db.Models.Source = 'manifest'`) fails it too. Not checked by a migration tool's boot (`resolveMigrationTool()`). |
| `db.Explain.Enabled` | `boolean` | `false` | `true`, `false` | Record builders slower than `SlowQueryMs` to every `SlowQuerySink`; off, the driver keeps no statement, binding or timestamp. See [Slow queries](13-observability-and-resilience.md#slow-queries). |
| `db.Explain.SlowQueryMs` | `number` | `200` | ms, `>= 0` | A builder whose statements took at least this long in total is recorded. |
| `db.Explain.MaxPerMinute` | `integer` | `10` | `>= 0` | EXPLAIN calls per minute; past that a record carries `planError: 'explain rate limit reached'`. |
| `db.Explain.CaptureBindings` | `boolean` | `false` | `true`, `false` | Keep bindings, the values a plan prints and the EXPLAIN error message in a record. |
| `db.Models.Source` | `'database' \| 'manifest'` | `'database'` | `'database'`, `'manifest'` | Where model columns come from at boot. `'manifest'` (with `system.manifest.mode = 'require'`) uses `app.manifest.json` and keeps `tableInfo()` for drift checks of declared columns only. See [Model columns from the manifest](23-manifest-model-source.md). |
| `db.WriteCapture.MaxRows` | `integer` | `0` | `>= 0`, `0` is unlimited | Most rows one captured statement may touch. See [Write capture](25-write-capture.md). |
| `db.WriteCapture.Required` | `string[]` | `[]` | table names | Tables whose writes must have a capture observer. See [Write capture](25-write-capture.md). |
| `system.dirs.migrations` | `string[]` | `[]` | directory paths | Directories scanned for migration files. See [Migrations](10-migrations.md). |

How each driver applies `Pool.*` and `Options` is driver-specific: see [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md) and [`@spinajs/orm-pglite`](../orm-pglite/README.md).

`IDriverOptions` is the type of one entry, and `IPoolOptions` the type of its `Pool`. `ORM_CONFIGURATION_SCHEMA` is the JSON schema of the `db.*` keys. The package registers it with the configuration service on import, so a wrong value fails the configuration check at boot. Of `Connections`, `DefaultConnection` and `Aliases` it checks only the shape: a list of objects, a string and an object. The keys inside one entry of `db.Connections` are not checked.

```ts
this.Config = _.merge(this.Config, {
  db: {
    DefaultConnection: 'main',
    Aliases: { 'user-sessions': 'main' },
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-mysql',
        Host: '127.0.0.1',
        Port: 3306,
        User: 'app',
        Password: 'secret',
        Database: 'shop',
        Pool: { Min: 2, Max: 20, AcquireTimeout: 5000 },
      },
    ],
  },
});
```

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `Orm` | Opens connections, registers models and migrations, runs the boot check, reads table info, wires relations. Exposes `Connections`, `Replicas` (per connection name), `Router`, `Models`, `Migrations`, `StrictTableCheck`, `ColumnDrift`, `reloadTableInfo(options?)`, `addConnection()`, `removeConnection()`, `closeIdleConnections()`, `dispose()`. | `Orm` | Not overridden. |
| `OrmMigrationGuard` | The boot check `Orm.resolve()` runs. One per DI container. See [Migrations: boot check](31-running-migrations.md#boot-check-diresolveorm). | `OrmMigrationGuard` | Not overridden. `resolveMigrationTool()` resolves it disabled before the `Orm`. |
| `OrmMigrator` | Applies the migrations and their `data()` seeds over one `Orm`; the `Orm` never resolves it. See [Running migrations](31-running-migrations.md#ormmigrator). | `OrmMigrator` | Not overridden. Get it from `resolveMigrationTool()`. |
| `OrmDriver` | One database connection: executes builders, opens transactions, creates query builders, probes health. | Dialect drivers: `SqliteOrmDriver`, `MySqlOrmDriver`, `MySqlSSHOrmDriver`, `MsSqlOrmDriver`, `PostgresOrmDriver`, `PgliteOrmDriver` | Register a driver class under the token named in `db.Connections[].Driver`. |
| `OrmConnection` | DI factory returning the driver stored under the name the `ConnectionRouter` picks, or `null`. | Registered by `Orm.resolve()` | Not overridden. |
| `ConnectionRouter` | Picks the connection a lookup by name gets. See [Routing a connection lookup](#routing-a-connection-lookup). | `DefaultConnectionRouter` (the name asked for) | `@Injectable(ConnectionRouter)` before the `Orm` resolves. |

### `OrmDriver` public members

| Member | Meaning |
| --- | --- |
| `Options` | The connection entry merged over the defaults. |
| `Container` | Child DI container of this connection. Compilers, statements, converters and the `ServerResponseMapper` are resolved from it. |
| `Log` | The connection's logger, `orm-driver-<Name>`. |
| `SupportedIsolationLevels` | Isolation levels `transaction()` accepts. Empty by default. |
| `ResponseSchemaTypes` | Driver-specific JSON-schema shapes for response schemas. See [JSON schema](11-json-schema.md). |
| `Transactions` | The connection's `Transactions` service: `Current` (the `ITransactionContext` in scope on this async path, or `undefined`), `InScope` (the transaction a statement issued now runs in or waits for, also while its COMMIT or ROLLBACK is in flight), `afterCommit()`, `lockTableShared()`, `schemaChange()`, `outsideTransaction()`, `writtenTables()`, `sessionSettings()`. See [Transactions](08-transactions.md). |
| `execute(builder)` | Abstract. Executes a builder on the database. |
| `executeStream(builder, { batchSize })` | Reads a select through a server-side cursor. The base throws `StreamNotSupported`. Call [`query.stream()`](20-streams.md) instead: it falls back to pages. |
| `canStreamNatively()` | Whether a stream started now may hold a cursor: the driver has the `streaming` feature, no transaction is in scope and no session settings apply. It opens a deferred connection first, because some drivers know the answer only once connected. |
| `explain(sql, bindings, rawSql?)` | Optional. Returns the `QueryPlan` of a statement without running it. SQL Server has none. See [Slow queries](13-observability-and-resilience.md#slow-queries). |
| `ping()` | Abstract. Resolves `false` when the database is unreachable. |
| `connect()` / `disconnect()` | Abstract. Open and close the connection. |
| `supportedFeatures()` | Abstract. Returns `ISupportedFeature`. |
| `schema()`, `index()` | The schema and index builders of this connection. `schema()` answers the schema DDL and the schema questions `schemaExists()`, `tablesIn()`, `schemaComment()`, `createSchema()`, `dropSchema()`, `schemaCommentStatement()` and `schemaNameRefusal()`. See [Schema builder](09-schema-builder.md#schemas). |
| Catalog reads | `driver.schema().tableInfo(name, schema?)`, `tableIndexes()`, `tableForeignKeys()`, `foreignKeysEnforced()`; the `supportedFeatures()` flags `tableIndexes`, `tableForeignKeys` and `foreignKeyEnforcement` say which of the last three a driver answers. `tableInfo()` returns the table's `IColumnDescriptor[]`, or `null` for a missing table; `findColumn(columns, name)` from `@spinajs/orm` picks one column: the exact name, else the only one equal ignoring case, with `Name` spelled as the table spells it. See [Schema builder](09-schema-builder.md#reading-the-catalog). |
| `schemas()` | The schemas this connection reads, in lookup order: on PostgreSQL and PGlite the search path of `Options.Schema`, `['public']` when it names none. Other drivers throw `NotSupported` naming the driver class. |
| `optionsForSchemas(schemas, options = this.Options)` | A copy of `options` changed so that a connection of this driver reads `schemas`, in that order: on PostgreSQL and PGlite `Options.Schema` becomes the list. PGlite throws `NotSupported` when `options` name no `Options.Shared` instance; other drivers throw `NotSupported` naming the driver class. The argument is not changed. |
| `sharesServerWith(other)` | Whether one statement of this connection may name a table of `other`: same driver class, same `SharedServer` value. |
| `ansiQuotedIdentifiers()` | Whether the dialect quotes identifiers with double quotes. The SQL sanitizer of spans and slow query records reads it. |
| `select<T>()`, `insert()`, `update<T>()`, `del<T>()`, `truncate(table)` | Query builders bound to this connection. See [Query builder](05-query-builder.md). |
| `clock()` | The connection's `ClockQueryBuilder`, a new one per call: `now()` and `ago(amount, unit)` return a `ClockExpression`, a `RawQuery` the database computes (`where('ExpiresAt', '>', driver.clock().now())`, `where('CreatedAt', '<', driver.clock().ago(7, 'day'))`), and `epochMillis()` reads the database time in epoch milliseconds. See [Filtering](28-filtering.md). |
| `transaction(cb, options?)` | Runs `cb` in a transaction; forwards to `Transactions.run()`; `cb` is a `TransactionCallback<R>`: `(driver: OrmDriver) => Promise<R>`. See [Transactions](08-transactions.md). |
| `MaxBindings`, `MaxInsertRows` | The server's parameters per statement and rows per `VALUES` list. `Infinity` unless the driver declares them: `MaxBindings` is `32766` on SQLite, `65535` on MySQL and PostgreSQL, `2000` on MSSQL; `MaxInsertRows` is `1000` on MSSQL. `InsertQueryBuilder` splits a multi-row insert to stay within both. See [SQL helpers](17-sql-helpers.md#batches). |
| `Lifecycle` | The connection's `ConnectionLifecycle`, one per driver: `State`, `setState(state)`, `opened()`, `whenOpen(run)` (opens a deferred connection, then runs `run`), `trackUse()` (marks the connection as used until the function it returns is called; a driver calls it around a cursor), the effective pool and resilience settings (`resolvedPoolOptions()`, `resolvedResilienceOptions()`), the life of a connection added at run time (`deferConnect(prepare?)`, `Deferred`, `Idle`, `LastUse`, `closeIfIdle(idleMs, now?)`, `retire()`: it opens on first use, closes when idle, and refuses statements once retired; `Orm.addConnection()` and `removeConnection()` call them), `withReconnect(operation)`, the health probe (`startHealthCheck()`, `stopHealthCheck()`) and the metrics (`publishPoolMetrics()`, `observeAcquireSeconds(s)`). See [Connections added at run time](#connections-added-at-run-time) and [Observability and resilience](13-observability-and-resilience.md). |
| `poolMetrics()` | Engine hook: the driver's pool now (`Size`, `InUse`, `Waiting`). The base reports an empty pool; drivers with a real pool override it. `Lifecycle.publishPoolMetrics()` publishes it. |
| `isRetryableError(err)` | Whether `Lifecycle.withReconnect()` may run the statement again: `false` inside a transaction and for `WriteOutcomeUnknown`, else the answer of the protected engine hook `isTransportError(err)`, which drivers override to add their own codes. |

`ISupportedFeature` tells the ORM what the dialect can do:

| Field | Type | Meaning |
| --- | --- | --- |
| `events` | `boolean` | The database supports scheduled events. |
| `insertReturning` | `boolean` | A plain `INSERT` can echo inserted rows with `RETURNING` / `OUTPUT`. |
| `concurrentTransactions` | `boolean` (optional, default `true`) | Two outermost transactions can be open at once. `false` (SQLite, PGlite) makes `transaction()` queue outermost calls. |
| `nativeJson` | `boolean` (optional, default `false`) | The database has a JSON column type of its own. Without it, `json()` columns are stored as text. `true` on MySQL, PostgreSQL and PGlite. |
| `upsertGuard` | `boolean` (optional, default `false`) | Its `OnDuplicateQueryCompiler` honours `onDuplicate().whenSame(column)` (see [Guarded upserts](29-insert-update-and-delete.md#guarded-upserts)). `true` on every SQL driver of this repository (PostgreSQL, PGlite, MySQL, SQLite, SQL Server). |
| `upsertConflict` | `'target' \| 'anyUnique'` (optional) | Which unique keys can turn an upsert into an update: only the columns `onDuplicate()` names (`'target'`: PostgreSQL, PGlite, SQLite), or every unique key of the table (`'anyUnique'`: MySQL). Unset on SQL Server: the write capture then checks both. |
| `sessionSettings` | `boolean` (optional, default `false`) | The driver sends `SessionSettings` (from `ConnectionSessionSettings`) as transaction-local settings when a transaction begins. `true` on PostgreSQL and PGlite. Features that depend on those settings, such as tenant row level security, check this flag. |
| `millisecondDateTimes` | `boolean` (optional, default `false`) | The `dateTime()` and `timestamp()` columns the ORM creates keep milliseconds. Without it, callers compare instants to the second. `true` on SQLite, MySQL, PostgreSQL and PGlite; unset on SQL Server. The authz change log and replay read their precision from it. |
| `streaming` | `boolean` (optional, default `false`) | `executeStream()` reads a server-side cursor. Without it `stream()` reads keyset pages. `true` on MySQL, SQL Server, PostgreSQL and PGlite. SQLite sets it only for a file database with a read pool in WAL mode. |
| `tableIndexes`, `tableForeignKeys` | `boolean` (optional, default `false`) | `schema().tableIndexes()` and `tableForeignKeys()` answer. `true` on every SQL driver of this repository. |
| `foreignKeyEnforcement` | `boolean` (optional, default `false`) | `schema().foreignKeysEnforced()` answers. `true` on SQLite only. |

Insert and update responses are normalized to `DbServerResponse` (`RowsAffected`, `LastInsertId`, `Returning`) by the connection's `ServerResponseMapper`, whose `insertedKeys()` reports the keys of the rows an insert wrote: by default the keys in the `RETURNING` rows; any other rule is the connection package's (see [MySQL](../orm-mysql/04-inserts-and-generated-keys.md), [MSSQL](../orm-mssql/04-inserts-and-upserts.md), [SQLite](../orm-sqlite/05-inserts-and-upserts.md)). See [Architecture](12-architecture.md). To write a new driver, see [Adding a new SQL dialect](../orm-sql/07-adding-a-sql-dialect.md).

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

export async function bootstrapDatabase(): Promise<Orm> {
  // @Injectable already registers it on import; the explicit call keeps the token next to the config.
  DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  return await DI.resolve(Orm);
}
```

## Routing a connection lookup

Every place that looks a connection up by name (a model query, `modelDriver()`, `ormConnection()`, a relation, a unit
of work, `Model.driver()`, `Model.transaction()`, `executeSql()`) asks one port, `ConnectionRouter`, which connection it
gets. The default answers the name it was asked for, so nothing changes unless a package registers a router.

```ts
import { Injectable } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { ConnectionRouter } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';

@Injectable(ConnectionRouter)
export class ReportsRouter extends ConnectionRouter {
  public route(model: Class<ModelBase> | undefined, base: string): string {
    return base === 'default' && model?.name.startsWith('Report') ? 'reports' : base;
  }
}
```

- Register the router before the Orm resolves; the last one registered is used (`Orm.Router`).
- `route()` is synchronous and runs on every lookup: keep it to a comparison.
- A name it returns must be a registered connection. Another name throws `OrmConnectionMissing`; the lookup never falls
  back to the name it was asked for.
- The lookup happens when a query, a relation or a unit of work is created, and the result stays with that object.
- Not routed: `Orm.Connections.get(name)`, the boot table read, migrations and the boot check. They name a connection.
- `DI.resolve(ORM_CONNECTION, [name, model])` is the lookup itself, for code of your own that acts for a model. It
  answers `null` for no name.
- `hasOwnTable(model)` (default `true`) tells the boot table read that a model's table is not on its own connection;
  the model then keeps its declared columns, is not reported missing, and is read only by
  `orm.reloadTableInfo({ models: [Model], schema: 'name' })` from the schema that holds the table. A later read that
  names no schema keeps the columns that read found. `schema` is the name `schema().tableInfo()` takes: a schema on PostgreSQL,
  a database on MySQL and SQL Server.
- A unit of work's `save()` treats a member as on the root's connection when the router answers the root's driver for
  that member's model, so a model whose `@Connection` is an alias of the root connection is saved, not refused.
- A connection the router answers is another session: inside a transaction opened on the base connection, a
  statement routed elsewhere runs outside it and commits on its own. A router that must keep one transaction refuses
  in `route()` when the base connection has `Transactions.Current` set.

## Connections added at run time

`db.Connections` are opened when the Orm boots. A connection that is only known later (one per tenant, one for a
maintenance job) is registered on the resolved Orm:

```ts
const orm = await DI.resolve(Orm);
orm.addConnection('reports', { Driver: 'orm-driver-postgres', Name: 'reports', Host: 'db', Database: 'app' }, { idleCloseMs: 60_000 });

await ormConnection('reports').select().from('monthly');   // the pool opens here
await orm.removeConnection('reports');
```

The third argument is an `IRuntimeConnectionLifetime`:

| Lifetime option | Meaning |
| --- | --- |
| `idleCloseMs` | Close the pool after this long without a statement, an open transaction or an open cursor (`stream()`). The connection stays registered and opens again for its next statement. Unset or `0`: it stays open. |
| `maxOpen` | When this connection is added, at most this many of the run-time connections added with `maxOpen` stay registered. The least recently used idle ones are removed; with none idle, `addConnection` throws `RuntimeConnectionLimit`. A connection added without `maxOpen` is neither counted nor removed. |
| `prepare(options)` | Awaited before each open. Its result is merged into the connection's options, for a value that is only known asynchronously. |

- `addConnection` is synchronous and opens nothing. A connection error surfaces at the first statement.
- The driver class must hand out an object per connection (`@NewInstance()`, as every dialect driver does); a shared
  driver object is refused. So are a name already in use and a driver whose `resolve()` is asynchronous, all with
  `OrmException`.
- A run-time connection has no read replicas (`Replicas` in its options throws `OrmException`) and no health-check timer; a statement that meets a dead socket reconnects.
- `removeConnection` frees the name at once and closes the pool. Work still running on the connection fails with
  `OrmConnectionRemoved` at its next statement, and a driver object someone kept refuses further statements the same
  way: look the connection up again.
- The Orm closes every run-time connection when it is disposed.
- Boot connections cannot be removed.
- `driver.Lifecycle.Deferred` is true for a connection added at run time. The audit sweeps of `@spinajs/audit-orm` and the
  coverage move of `@spinajs/orm-history` leave such connections out; code of your own that walks `orm.Connections` as
  one database per entry should do the same.

## Important behaviour

- Connections open one after another, in `db.Connections` order. The first failure aborts `Orm.resolve()`. A boot that fails, here or in a later step, disconnects every connection it opened.
- `Orm.resolve()` applies no migration and runs no `data()` seed. With `db.MigrationCheck` at `'fail'` (the default) it rejects with `PendingMigrationsException` until `npx spinajs migrate-up` has applied everything; the message names the migrations, their connections and the command.
- A configuration that still sets `db.Connections[].Migration.OnStartup`, with any value, fails the boot with an `OrmException` naming the key and `npx spinajs migrate-up`.
- `OrmMigrationGuard` is cached per container and keeps the options it was first resolved with. After `DI.uncache(Orm)`, uncache `OrmMigrationGuard` (and `OrmMigrator`) as well, or the next resolve reuses the old guard.
- `Orm` logs only `Database`, `User`, `Host`, `Port`, `Filename`, `Driver` and `Name` of a connection. `Password` never reaches the log.
- `default` and every alias point to the same driver instance as the connection they name. They share one pool and one health probe.
- `Orm.dispose()` stops the health probe and calls `disconnect()` once per `Orm.Connections` entry. A driver stored under `default` or an alias is disconnected more than once, so `disconnect()` must be idempotent. It also stops the sweep for idle connections, retires the connections added at run time, disconnects the read replicas and releases the storage of each `Transactions` service.
- A connection that fails to close does not keep the others open: `Orm.dispose()` closes them all, then rejects with one `AggregateError` that names each connection that failed. `DI.dispose()` prints it and goes on with the other services.
- `db.Connections[].DefaultConnection: true` has no effect. Only `db.DefaultConnection` creates the `default` entry.
- An unknown target in `db.Aliases` logs `Connection alias <alias> points at <name>, which does not exist; models and migrations on <alias> are skipped`, and boot continues. A package can therefore default an alias (`db.Aliases.authz: 'default'`) without breaking an app that has no `default` connection.
- Model static methods (`where`, `get`, `query`, ...) throw `OrmException` (`Invoice.where(): the Orm has not installed the model methods of Invoice; decorate it with @Model(), import it before DI.resolve(Orm) and await that resolve before the call`) until `Orm.resolve()` completes. `Orm` installs them in step 10, on the models registered by then only. A class whose `@Model` runs after the root container's `Orm` resolved logs `Model Invoice was registered after the Orm resolved; ...` on the `ORM` logger and keeps the throwing statics.
- A model with no `@Connection`, or with a name missing from `Orm.Connections`, is left without a driver. `Orm` logs `Cannot find connection ... in connection list` and continues.
- Every model a package registers by import is checked, used or not. An app importing `@spinajs/authz-abac` registers `PolicyRecord`, so with `db.StrictTableCheck` on it needs the `authz_policy` table on the connection `db.Aliases.authz` names, or `db.StrictTableCheck: false`. The same holds for the record models of `@spinajs/authz-rbac` and `@spinajs/authz-orm` on the same alias.
- `orm.reloadTableInfo(options?: IReloadTableInfoOptions)` only warns unless passed `{ strict: true }`. `models` limits the read to those model classes; `strict` then still covers every registered model: one an earlier read recorded missing is read again, so a table created since counts as present. `OrmMigrator.migrate()` calls it with the models its migrations touched. Call it after creating, or attaching, the table of a model that read as missing: until then that model's writes are refused (step 9 above).
- Each driver has its own child container. A registration in `driver.Container` affects only that connection.
- A failed boot check or a failed `db.StrictTableCheck` check rejects `DI.resolve(Orm)`: the `Orm` disposes the connections it opened and is not cached.

## Best practices

- Resolve `Orm` once in the application bootstrap and `await` it before any model or repository code runs.
- Services backed by the ORM inject the `Orm` (`@Autoinject(Orm)`). A migration uses them in `data()`, which runs after the models its run touched were re-read.
- In a reusable package, bind models to a package-specific name (`@Connection('user-sessions')`) and let the application map it with `db.Aliases`.
- Set `db.DefaultConnection` and use `@Connection('default')` for application models, so switching databases is a config change.
- Boot tools that inspect or repair migrations with `resolveMigrationTool()`, as `@spinajs/orm-cli` does.
- Apply migrations before the app starts: `npx spinajs migrate-up` in the deploy step. The boot check names whatever is still pending; with `db.StrictTableCheck` on, `Orm.resolve()` then names any table still missing.
- Use `orm.Connections.get(name)` or `DI.resolve('OrmConnection', [name])` for raw queries; check the result for `undefined` / `null`.

## Patterns and antipatterns

```ts
// Don't: model statics are installed by Orm.resolve(); this throws OrmException
const unpaid = await Invoice.where('Status', 'unpaid');
await DI.resolve(Orm);

// Do
await DI.resolve(Orm);
const unpaid = await Invoice.where('Status', 'unpaid');
```

```ts
// Don't: a model imported after the Orm resolved is never bound, and every static call throws
await DI.resolve(Orm);
const { Invoice } = await import('./models/Invoice.js');

// Do: import every module that declares models first
import { Invoice } from './models/Invoice.js';
await DI.resolve(Orm);
```

```ts
// Don't: migrate from a server's own start-up; every replica waits for the migration lock before it serves,
// and the Orm it caches was booted without the boot check
const migrator = await resolveMigrationTool();
await migrator.migrate();
await startHttpServer();

// Do: migrate in the deploy step (npx spinajs migrate-up), then boot; the boot check verifies it
const orm = await DI.resolve(Orm);
await startHttpServer();
```

```ts
// Don't: an entry of `Connections` has no such key; it is ignored, so no `default` connection exists
db: { Connections: [{ Name: 'main', Driver: 'orm-driver-mysql', DefaultConnection: true }] }

// Do
db: { DefaultConnection: 'main', Connections: [{ Name: 'main', Driver: 'orm-driver-mysql' }] }
```

## Examples

### Split a shop database from a read-only reporting replica

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class ShopConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'shop',
        Aliases: { reporting: 'shop-replica' },
        Connections: [
          {
            Name: 'shop',
            Driver: 'orm-driver-mysql',
            Host: 'db-primary.internal',
            Port: 3306,
            User: 'shop',
            Password: 'secret',
            Database: 'shop',
            Pool: { Min: 2, Max: 20 },
          },
          {
            Name: 'shop-replica',
            Driver: 'orm-driver-mysql',
            Host: 'db-replica.internal',
            Port: 3306,
            User: 'reporting',
            Password: 'secret',
            Database: 'shop',
            Pool: { Max: 5 },
          },
        ],
      },
    });
  }
}
```

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Status: string;
}

@Connection('reporting')
@Model('order_totals')
export class OrderTotal extends ModelBase<OrderTotal> {
  @Primary()
  public CustomerId: number;

  public Total: number;
}
```

### Run a raw report query on a named connection

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

interface PaidTotalRow {
  CustomerId: number;
  Total: number;
}

export async function paidTotals(): Promise<PaidTotalRow[]> {
  const orm = await DI.resolve(Orm);
  const reporting = orm.Connections.get('reporting');

  if (!reporting) {
    throw new Error('connection "reporting" is not configured');
  }

  return await reporting.select<PaidTotalRow[]>().from('order_totals').where('Status', 'paid');
}
```

### Report migration status without migrating

```ts sample
import { DI } from '@spinajs/di';
import { IMigrationStatusEntry, Orm, resolveMigrationTool } from '@spinajs/orm';

export async function pendingMigrations(): Promise<IMigrationStatusEntry[]> {
  const migrator = await resolveMigrationTool();

  try {
    const status = await migrator.Runner.status();
    return status.filter((entry) => entry.pending);
  } finally {
    await (await DI.resolve(Orm)).dispose();
  }
}
```

## Related

- [Models](02-models.md): `@Model` and column decorators on the classes `@Connection` binds.
- [Transactions](08-transactions.md): `OrmDriver.transaction()` and the `Transactions` service.
- [Migrations](10-migrations.md#configuration): the `Migration.*` keys.
- [Running migrations](31-running-migrations.md): `OrmMigrator` and the boot check.
- [Architecture](12-architecture.md): what a driver registers in its container.
- [Observability and resilience](13-observability-and-resilience.md): connection state, health probe, retries and pool metrics.
- [Read replicas](24-read-replicas.md): `Replicas`, `ReadPreference` and `StickyPrimary`.
- [Session settings](34-session-settings.md): transaction-local settings on every statement of a connection.
- [`@spinajs/orm-sql`](../orm-sql/README.md): `SqlDriver`, the base of every dialect driver.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-postgres`](../orm-postgres/README.md), [`@spinajs/orm-pglite`](../orm-pglite/README.md): driver tokens, pool and driver-specific options.
