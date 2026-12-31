# Observability and resilience

Every `OrmDriver` has a `ConnectionLifecycle`, reached as `driver.Lifecycle`. It tracks a `ConnectionState`, probes the database on a timer, and publishes pool gauges and an acquire-time histogram to the shared Prometheus registry. Drivers that opt in also retry a statement after a transport failure, reconnecting with bounded exponential backoff. Use this to expose database health and pool saturation, and to survive a database restart without failing requests.

## How it works

### Health probe

1. `Orm.resolve()` calls `driver.Lifecycle.startHealthCheck()` after each connection opens (see [Connections](01-connections.md)). With `Resilience.HealthCheckInterval` at `0` nothing is scheduled. A second call is a no-op.
2. Every `HealthCheckInterval` ms the lifecycle runs one probe. It first calls `publishPoolMetrics()`, which reads the driver's `poolMetrics()` and its own `State` and sets the gauges.
3. It calls the driver's `ping()`. On `true` the state becomes `Connected`.
4. On `false` or a thrown error the state becomes `Degraded` and the lifecycle calls the driver's `connect()` once. The base class keeps `Degraded` even when that succeeds, until the next successful probe; the bundled drivers set `Connected` inside their own `connect()`. A failed reconnect is logged, never thrown.
5. `Orm.dispose()` calls `Lifecycle.stopHealthCheck()` on every connection. The timer is `unref()`-ed, so it never keeps the process alive.

### Retry on transport failure

1. A driver that opts in runs each statement through `this.Lifecycle.withReconnect()`. `MySqlOrmDriver` and `PostgresOrmDriver` do. `SqliteOrmDriver` retries `SQLITE_BUSY` in a private loop on the same handle and never calls `withReconnect()` or reconnects (see [Important behaviour](#important-behaviour)). `MsSqlOrmDriver` has none.
2. On success the state becomes `Connected` and the result is returned.
3. On an error, the driver's `isRetryableError(err)` decides. A non-retryable error (a syntax error, a constraint violation) is rethrown at once, untouched.
4. On a retryable error the state becomes `Degraded`. The lifecycle waits `backoffDelay(attempt, RetryDelay, MaxRetryDelay)` ms, sets `Connecting`, calls `connect()`, and runs the statement again. A failed `connect()` sets `Degraded` and the loop continues. Statements and the health probe that lost the same connection share one `connect()`; one that finds the connection already replaced runs again without another.
5. After `MaxRetries` retries (`MaxRetries + 1` attempts in total) the state becomes `Disconnected` and the last error is thrown.

```mermaid
sequenceDiagram
  participant Timer
  participant Lifecycle as ConnectionLifecycle
  participant Driver as OrmDriver
  participant Metrics as Metrics (telemetry-common)
  participant DB as Database
  Timer->>Lifecycle: tick (HealthCheckInterval)
  Lifecycle->>Driver: poolMetrics()
  Lifecycle->>Metrics: orm_pool_size / in_use / waiting / connection_state
  Lifecycle->>Driver: ping()
  Driver->>DB: SELECT 1
  alt alive
    Lifecycle->>Lifecycle: setState(Connected)
  else unreachable
    Lifecycle->>Lifecycle: setState(Degraded)
    Lifecycle->>Driver: connect()
  end
```

### Connection states

`ConnectionState` values, read from `driver.Lifecycle.State`:

| Value | Meaning |
| --- | --- |
| `Disconnected` (`'disconnected'`) | Initial state, after `disconnect()`, and after the retry loop gives up. |
| `Connecting` (`'connecting'`) | A reconnect inside the retry loop is in progress. |
| `Connected` (`'connected'`) | The last statement or probe succeeded. |
| `Degraded` (`'degraded'`) | A probe failed or a reconnect is in progress. Queries are still attempted. |

Each transition is logged once on the driver's logger (`orm-driver-<Name>`) as `connection <Name> is <state> (was <previous>)`: `Connected` at `info`, `Degraded` at `warn`, `Connecting` at `trace`. `Disconnected` is logged at `warn` when the retry loop gives up, and at `debug` when `disconnect()` closes the connection (`Orm.dispose()`, a migration tool closing its `Orm`). A driver tells the two apart through the second argument of `Lifecycle.setState(state, lost = false)`: `withReconnect()` passes `true`, a driver's own `disconnect()` passes nothing.

### Published metrics

Metrics go into the `Metrics` singleton from `@spinajs/telemetry-common`. `@spinajs/telemetry` re-exports that class, so its `/metrics` endpoint renders these metrics with no wiring. Every metric carries one label, `connection`, set to `db.Connections[].Name`.

| Metric | Constant | Type | Updated | Meaning |
| --- | --- | --- | --- | --- |
| `orm_pool_size` | `ORM_METRIC_POOL_SIZE` | gauge | each probe tick | Open connections, idle and in use. |
| `orm_pool_in_use` | `ORM_METRIC_POOL_IN_USE` | gauge | each probe tick | Connections checked out by a query. |
| `orm_pool_waiting` | `ORM_METRIC_POOL_WAITING` | gauge | each probe tick | Callers waiting for a free connection. |
| `orm_connection_state` | `ORM_METRIC_CONNECTION_STATE` | gauge | each probe tick | `1` when `State` is `Connected`, `0` otherwise. |
| `orm_pool_acquire_seconds` | `ORM_METRIC_ACQUIRE_SECONDS` | histogram | each pool acquire | Seconds spent acquiring a pooled connection. Buckets: `ORM_ACQUIRE_BUCKETS_SECONDS` (0.5 ms to 10 s). |

`ORM_METRIC_PREFIX` (`orm`) holds the prefix, and `ORM_METRIC_KEY_POOL_SIZE`, `ORM_METRIC_KEY_POOL_IN_USE`, `ORM_METRIC_KEY_POOL_WAITING`, `ORM_METRIC_KEY_ACQUIRE_SECONDS` and `ORM_METRIC_KEY_CONNECTION_STATE` the names without it, which are the keys of the map below. `ormMetrics()` returns the ORM's `MetricMap`, defined once per `Metrics` instance, or `null` when `Metrics` cannot be resolved. `ormGauge(map, key)` and `ormHistogram(map, key)` narrow an entry of that map.

### Driver support

| Driver | Retry loop | `poolMetrics()` | Acquire histogram | Sets `State` in `connect()` / `disconnect()` |
| --- | --- | --- | --- | --- |
| `MySqlOrmDriver` | yes | yes | yes | yes |
| `PostgresOrmDriver` | yes | yes | yes | yes |
| `PgliteOrmDriver` | no: a reconnect would replace an in-memory database with an empty one | yes; `Size` is always `1` | yes | yes |
| `SqliteOrmDriver` | own: `SQLITE_BUSY` only, same handle, no reconnect | `Size` only; `InUse` and `Waiting` are always `0` | no | yes |
| `MsSqlOrmDriver` | no | no (base: all `0`) | no | yes |

### Query spans

Every statement a builder executes through `SqlDriver.execute` produces one OpenTelemetry span named `db.query`, kind `CLIENT`, on the provider `@spinajs/tracing` owns. Its parent is the active span: the HTTP request, a queue consumer, a scheduler step. A builder that compiles to several statements (a schema builder, a chunked insert) gets one span per statement. Tracing runs in id-only mode by default, so the span carries ids and nothing is recorded or exported until a processor is attached.

| Attribute | Set | Meaning |
| --- | --- | --- |
| `db.system.name` | always | `sqlite`, `postgresql`, `mysql`, `microsoft.sql_server`, or the driver token without its `orm-driver-` prefix. |
| `spina.db.connection` | always | `db.Connections[].Name` of the connection that ran the statement. A select that failed on a read replica and ran again on another connection has two spans. |
| `db.operation.name` | while recording | The statement's first keyword (`SELECT`, `INSERT`, `CREATE`, …). A `WITH` statement is named by its builder. |
| `db.query.text` | while recording | The statement with every literal replaced by `?`, at most 2048 characters. |
| `spina.db.fingerprint` | while recording | 16 hex characters of the statement's shape: literal values, whitespace, letter case and the length of `IN (…)` lists and multi-row `VALUES` do not change it. |
| `db.collection.name` | while recording | The table of a query builder. A raw fragment (`executeSql`) has none. |
| `db.response.returned_rows` | on success | Rows of an array result; for a stream, the rows it yielded. Still incubating in the OTel semantic conventions. |
| `error.type` | on failure | The class name of the error. The span status is `ERROR` with the same class name as its message. |

- Bindings and error messages never reach the span. A driver error often embeds the statement's parameters in its message; the message stays in the log line, which carries the same `traceId`.
- A streamed select (`SelectQueryBuilder.stream()` on a driver that holds a cursor) gets one span that ends when the stream ends: read to the end, left with `break` or `return()`, failed while reading, or failed while closing its cursor. A stream read with `next()` by hand and then dropped without `return()` never runs its cleanup: its cursor stays open until the connection is released, and its span is never ended and therefore never exported. `for await` and `stream()` always call `return()`.
- No span: a direct `executeOnDb()` call, and the transaction control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, savepoints).
- `sanitizeSql()` (exported from `@spinajs/orm`, as is `fingerprint()`) does not strip SQL comments or postgres dollar quoting (`$$…$$`). A quote inside either throws the literal matching off for the rest of that statement. The builders write neither; a raw fragment can.
- Backslash rule: whether `\'` ends a literal depends on the server and its mode. MySQL compiles `O'Brien` in a `CREATE VIEW` as `'O\'Brien'`, and with `NO_BACKSLASH_ESCAPES` the same text ends at `\'`; postgres reads `\'` as an escape only in an `E''` string. Any guess leaks on some connection, so the text is dropped from the literal that holds the first backslash on: `` SELECT * FROM `users` WHERE `Name` = 'O\'Brien' AND `Ssn` = '123' `` becomes `` SELECT * FROM `users` WHERE `Name` = ? ``.
- Double-quote rule: `"name"` is kept as an identifier only on a connection whose quoter writes identifiers in double quotes (postgres, `OrmDriver.ansiQuotedIdentifiers()`). On MySQL and SQLite, which quote with backticks, a double-quoted token is a string and becomes `?`.

### Slow queries

`SlowQueryMiddleware`, a `QueryMiddleware` at order 2000 registered by `@spinajs/orm`, turns every builder whose statements took at least `db.Explain.SlowQueryMs` in total into one `SlowQueryRecord` and hands it to every registered `SlowQuerySink`. It is off by default; the keys are listed in [Connections](01-connections.md#configuration).

| Field | Meaning |
| --- | --- |
| `fingerprint` | The statement's shape, as `spina.db.fingerprint` on the span. |
| `sql` | The sanitized statement (literals are `?`, the backslash and double-quote rules above apply). Several statements of one builder (a chunked insert) are joined with `;\n`. |
| `bindings` | Only with `db.Explain.CaptureBindings`. |
| `driver`, `connection` | The driver token and `db.Connections[].Name` of the connection that ran the statement (a read replica, when the select ran there). |
| `durationMs` | The driver's own measurement, summed over the builder's statements. |
| `at` | When the builder finished. |
| `traceId`, `spanId` | Of the `db.query` span of the first statement, also in id-only mode. |
| `plan` | The `QueryPlan` from `OrmDriver.explain()`, for a single select only. |
| `planError` | Why a planned statement has no plan: `explain rate limit reached`, `driver <token> cannot explain`, or the class name of the EXPLAIN error (followed by its message only with `CaptureBindings`). |

`LogSlowQuerySink` is the default sink: one warning per record on the `orm-slow-query` logger. Its line never carries plan values or error text, also with `CaptureBindings` on: it redacts the plan as described below and writes only the class name of an EXPLAIN error. Register your own sink next to it; every sink receives every record at the same time, and a sink that throws, or has not settled after 5 s (`SLOW_QUERY_SINK_TIMEOUT_MS`), is logged and does not hold up the others or the capture. A call that timed out is not cancelled, so a sink should bound its own work (a pool acquire timeout, a bounded queue); a sink with 100 calls unsettled gets no further records until one settles, and the number it missed is logged with the dropped count:

```ts
import { Injectable } from '@spinajs/di';
import { SlowQuerySink } from '@spinajs/orm';
import type { SlowQueryRecord } from '@spinajs/orm';

@Injectable(SlowQuerySink)
export class SlowQueryCollector extends SlowQuerySink {
  public readonly records: SlowQueryRecord[] = [];

  public record(entry: SlowQueryRecord): void {
    this.records.push(entry);
  }
}
```

- Off, the capture costs two boolean checks per statement: the driver keeps no statement, binding or timestamp. `db.Explain` is read once, at the first statement; `SlowQueryMiddleware.reload()` reads it again, forgets every remembered plan and starts a new `MaxPerMinute` window.
- The capture runs after `setImmediate`, once the result has gone back to the caller, and holds no reference to the builder. At most 100 captures (`MAX_PENDING_SLOW_QUERY_CAPTURES`) wait or run at once; a slow statement beyond that is not recorded, and the number dropped is logged when the next capture ends.
- A plan is attempted only for a builder with one statement in the select context, on the driver that ran it, with the statement's own bindings (databases cannot plan without them; they are not kept). A plan is remembered for 60 s per connection, `CaptureBindings` mode and fingerprint, for at most 1000 keys; a new key at capacity drops the least recently read plan. Overlapping captures of one key share one EXPLAIN, and at most `db.Explain.MaxPerMinute` EXPLAIN calls run per minute.
- `SlowQueryMiddleware.clock`, a `Clock` from `@spinajs/util` (default `SystemClock`), times the plan cache and the `MaxPerMinute` window. Both read it on every call, so a test can assign a `ManualClock` at any time and move it with `advance(ms)`:

  ```ts
  import { DI } from '@spinajs/di';
  import { QueryMiddleware, SlowQueryMiddleware } from '@spinajs/orm';
  import { ManualClock } from '@spinajs/util';

  const slowQueries = DI.resolve(Array.ofType(QueryMiddleware)).find((m): m is SlowQueryMiddleware => m instanceof SlowQueryMiddleware);
  const clock = new ManualClock(new Date('2026-01-01T00:00:00Z'));
  slowQueries!.clock = clock;

  // ...run the slow select, await slowQueries!.idle()...
  clock.advance(60_000); // the remembered plan has expired: the next capture runs EXPLAIN again
  ```
- No driver runs `EXPLAIN ANALYZE`, so the planned statement itself never runs: a `SELECT … INTO`, a `FOR UPDATE` or a select that calls a writing function is planned, not executed.
- An EXPLAIN never runs a second statement. What the builder compiled itself (quoted names, placeholders, the dialect's keywords) is planned as it is. Only SQL the caller wrote, a `RawQuery` anywhere in the builder or an `executeSql` fragment, is checked as text: such a statement with a `;` before its end, a comment (`--`, `/*`, `#`), a `$` or a backslash is recorded without a plan, also where it would have been safe: a `;` inside a string literal, a commented select, the postgres `#>` operator, `LIKE … ESCAPE ''`, a select wrapped in parentheses. `ExecutedStatement.rawSql` says which kind a statement is, and `OrmDriver.explain(sql, bindings, rawSql)` passes it on, so a driver checks the text only where it is caller-written.
- Postgres and MySQL print bound values inside plan conditions. Without `CaptureBindings` every `detail` of the plan is sanitized like `sql` (text from a literal with a backslash on is dropped), a bare `true`, `false` or `NULL` becomes `?` too (`IS [NOT] NULL`, `IS [NOT] TRUE` and `IS [NOT] FALSE` stay: builder SQL never binds after `IS` and PostgreSQL refuses `IS $1`, but a hand-written MySQL statement with `IS ?` keeps its boolean or null in the plan, because `mysql2` writes the value into the text), and `raw` is `null`; with it, the driver's plan is published as it is. The plan's shape can still give away a boolean or NULL binding, which no text redaction removes: postgres plans `"Flag" = false` as `(NOT "Flag")` and `"Name" = NULL` as `One-Time Filter`, and MySQL reports a contradiction as `Impossible WHERE`.
- `OrmDriver.explain()` runs outside the ambient transaction, on a connection of its own. A driver with one session cannot do that while a transaction is open (see the end of this section): never await `explain()` inside a transaction there. A capture made while a transaction is open on PGlite waits for it to end and gets its plan after the commit. It ends with `planError` only when the transaction holds the session longer than the pool's `AcquireTimeout` (10 s by default), and never with session settings, where it queues behind the transaction.
- Streams, direct `executeOnDb()` calls and transaction control statements are not recorded.
- SQLite, postgres (and PGlite) and MySQL plan their selects (below). MSSQL does not: a record of a select there carries `planError: driver <token> cannot explain`.

#### Plans: sqlite

`SqliteOrmDriver.explain(sql, bindings)` runs `EXPLAIN QUERY PLAN`, which plans the statement and never executes it, and returns a `QueryPlan` whose tree `normalizeSqlitePlan` builds from the rows: each row hangs under its `parent`, and a `SCAN t` or `SEARCH t` row keeps the table in `label` and moves the access path to `detail`. For a join with a subquery:

```text
QUERY PLAN
├── SEARCH u           USING INTEGER PRIMARY KEY (rowid=?)
├── LIST SUBQUERY 1
│   └── SCAN explain_order
└── SEARCH o           USING INDEX explain_order_user (UserId=?)
```

- It accepts a single `SELECT` or `WITH` statement and rejects anything else with `InvalidArgument`; the values are bound as parameters, never spliced into the statement.
- It runs outside the transaction in scope, on a connection of its own (`SqlDriver.runExplain`). SQLite without a read pool has one writer handle, so the EXPLAIN waits until an open transaction ends: never await `explain()` inside a transaction.

#### Plans: postgres

`PostgresOrmDriver.explain(sql, bindings)` runs `EXPLAIN (FORMAT JSON)`, and `normalizePostgresPlan` turns its `Plan` tree into `PlanNode`s. `PgliteOrmDriver` inherits both.

- `label` is the `Node Type`, followed by `on <relation>` and the alias when it differs from the relation: `Index Scan on explain_user u`.
- `detail` joins, with `; `, the `Join Type` (`Inner join`), the index (`using explain_user_pkey`), the conditions (`Hash Cond`, `Merge Cond`, `Index Cond`, `Recheck Cond`, `Join Filter`, `Filter`, `One-Time Filter`) and the `Sort Key` and `Group Key` lists. Every other key, `Output` included, stays in `raw`.
- `estimatedRows` is `Plan Rows`, `estimatedCost` is `Total Cost`, and `Plans` become the children.
- The bindings travel as statement parameters, and the planner prints their values in the conditions and keys. Unless `db.Explain.CaptureBindings` is set, they are replaced by `?`, and the double-quoted names stay. A boolean or NULL binding can still show in the shape: `(NOT "Flag")`, a `Result` with `One-Time Filter: ?`.

```text
Nested Loop                        Inner join
├── Index Scan on explain_user u   using explain_user_pkey; Index Cond: ("Id" = ?)
└── Seq Scan on explain_order o    Filter: ("UserId" = ?)
```

#### Plans: mysql

`MySqlOrmDriver.explain(sql, bindings)` runs `EXPLAIN FORMAT=JSON` and reads the document of `explain_json_format_version` 1, the 8.x default; `MySqlSSHOrmDriver` inherits it. `normalizeMysqlPlan` builds the tree in the document's key order:

| Document key | Node |
| --- | --- |
| `query_block` | `select #<select_id>`, cost `query_cost` |
| `table` | `<table_name> (<access_type>)`, rows `rows_examined_per_scan`, cost `prefix_cost`, detail `key <key>; where <attached_condition>` |
| `nested_loop` | `nested loop` |
| `ordering_operation`, `grouping_operation`, `duplicates_removal`, `windowing`, `buffer_result` | `order`, `group`, `distinct`, `window`, `buffer` |
| `union_result` | `union` |
| `attached_subqueries`, `optimized_away_subqueries`, `select_list_subqueries`, `order_by_subqueries`, `having_subqueries`, `group_by_subqueries` | their query blocks |
| `materialized_from_subquery` | `materialized` |
| `message` | its text (`Impossible WHERE`) |

`used_key_parts`, `ref`, `index_condition` and every other key stay in `raw`. `mysql2` writes the bindings into the statement text, so the server prints them as literals in `where …`. The redaction replaces them with `?`, a double-quoted token included, and cuts the condition at a literal that holds a backslash: MySQL 8.4 prints `O'Brien` as `'O\'Brien'`. A contradiction a boolean or NULL binding causes still shows as `Impossible WHERE`. MySQL also reads a lookup on a primary or unique key while it plans, so a redacted plan tells whether the row exists: `t (const)` when it does, `no matching row in const table` when it does not.

```text
select #1
└── nested loop
    ├── u (const)   key PRIMARY
    └── o (ref)     key explain_order_user
```

No driver runs `EXPLAIN ANALYZE`, and MSSQL has no `explain()`. On a driver with one session, an EXPLAIN cannot get a connection of its own while a transaction is open: sqlite without a read pool holds it until the transaction ends; PGlite fails it with the pool's acquire timeout, or never settles it when session settings apply. So never await `explain()` inside a transaction on either.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Resilience.HealthCheckInterval` | `number` | `30000` | ms, `0` disables | Interval of the health probe. Pool gauges are published on the same tick. |
| `db.Connections[].Resilience.MaxRetries` | `number` | `5` | `>= 0` | Reconnect attempts per failed statement before giving up. |
| `db.Connections[].Resilience.RetryDelay` | `number` | `200` | ms | First backoff delay; doubles on each attempt. |
| `db.Connections[].Resilience.MaxRetryDelay` | `number` | `5000` | ms | Upper bound of the backoff delay. |

Pool sizing (`db.Connections[].Pool.*`) is listed in [Connections](01-connections.md#configuration).

```ts
db: {
  Connections: [
    {
      Name: 'shop',
      Driver: 'orm-driver-mysql',
      Resilience: { HealthCheckInterval: 10000, MaxRetries: 3, RetryDelay: 100, MaxRetryDelay: 2000 },
    },
  ],
}
```

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `ConnectionLifecycle` | The connection's state, retry loop, health probe and metric publishing; one per driver, `driver.Lifecycle`. | `@NewInstance()` class of `@spinajs/orm`, resolved from the driver's container with `[driver]` on first use | Register a subclass in the driver's `resolve()`, after `super.resolve()`: `this.Container.register(MyLifecycle).as(ConnectionLifecycle)`. |
| `OrmDriver.poolMetrics()` | Engine hook: point-in-time `IPoolMetrics` (`Size`, `InUse`, `Waiting`). Must never throw. | Base returns `{ Size: 0, InUse: 0, Waiting: 0 }` | Override in a driver that owns a pool. |
| `driver.Lifecycle.observeAcquireSeconds(seconds)` | Records one pool-acquire wait in the histogram. Never throws. | `ConnectionLifecycle` | Call it from the driver's acquire callback: `this.Lifecycle.observeAcquireSeconds(s)`. |
| `driver.Lifecycle.publishPoolMetrics()` | Sets the four gauges. Never throws. | `ConnectionLifecycle`, run on every probe tick | Call it yourself when the probe is disabled. |
| `OrmDriver.isRetryableError(err)` | Decides whether `Lifecycle.withReconnect()` retries. | `false` inside a transaction and for `WriteOutcomeUnknown`, else `isTransportError(err)` | Override `isTransportError()` instead: the two refusals stay. |
| `OrmDriver.isTransportError(err)` | Engine hook (protected): whether the error means the transport died. | `isRetryableErrorCode(err)` | Override in a driver subclass to add dialect codes. |
| `isRetryableErrorCode(err)` | Walks `err` and its `inner` / `cause` chain (5 levels) for a `code` or `errno` in `RETRYABLE_ERROR_CODES`. | | Not overridden. |
| `RETRYABLE_ERROR_CODES` | `ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `ETIMEDOUT`, `EHOSTUNREACH`, `ENETUNREACH`, `ENOTFOUND`, `PROTOCOL_CONNECTION_LOST`, `PROTOCOL_SEQUENCE_TIMEOUT`, `PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR`, `PROTOCOL_ENQUEUE_AFTER_QUIT`, `ER_CON_COUNT_ERROR`, `SQLITE_BUSY` | | Read-only set. |
| `backoffDelay(attempt, base, max)` | `min(base * 2^attempt, max)`. | | Not overridden. |

```ts
import { DI } from '@spinajs/di';
import { someCause } from '@spinajs/exceptions';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

class ShopMySqlDriver extends MySqlOrmDriver {
  // isRetryableError() asks this only outside a transaction, so a statement of a transaction is never replayed
  protected isTransportError(err: unknown): boolean {
    return super.isTransportError(err) || someCause(err, (e) => e.code === 'ECONNABORTED');
  }
}

DI.register(ShopMySqlDriver).as('orm-driver-mysql');
```

### Slow-query capture in a driver of your own

A driver built on `SqlDriver` supports the capture without further code; it needs an `explain()` of its own for the plans. A driver that implements `OrmDriver.execute()` itself uses these exports of `@spinajs/orm`:

| Export | Does |
| --- | --- |
| `statementRecording()` | Whether the driver has to keep its statements. `setStatementRecording(on)` switches it; `SlowQueryMiddleware` calls it from `db.Explain.Enabled`. |
| `trackRawSql(compile)` | Runs `compile` and returns `[output, rawSql]`: `rawSql` says whether caller-written SQL went into the statement. A statement class that emits such text calls `noteRawSql()`. |
| `builder.Executed` | The statements run for the builder, `undefined` or empty when none was recorded. While recording is on, push one `ExecutedStatement` (`sql`, `bindings`, `durationMs`, `driver`, `rawSql`, `traceId?`, `spanId?`) per statement: `(builder.Executed ??= []).push(statement)`. |
| `isExplainable(sql)` | Whether the text is one `SELECT`, or a `WITH` that changes no data, without a comment, a backslash or a dollar quote. Refuse to explain caller-written SQL when it answers `false`. |
| `planNode(label, children?, { detail?, estimatedRows?, estimatedCost? })` | One `PlanNode` of the `QueryPlan` that `explain()` returns; it leaves out fields without a value. |
| `redactPlan(plan, ansiQuotedIdentifiers)` | The plan with every literal replaced by `?` and `raw` set to `null`. |
| `explainOptions()` | `db.Explain` as an `ExplainOptions`; everything off when no `Configuration` is resolved. |

## Important behaviour

- Only errors matched by `isRetryableError()` are retried: codes in `RETRYABLE_ERROR_CODES`, plus driver additions (MySQL: any error flagged `fatal`; Postgres: its own code set). Any other error is thrown on the first attempt.
- **`disconnect()` ends the retries.** From then on only `connect()` opens the connection: a statement that loses its connection while `disconnect()` runs, or waits to reconnect, rejects with the connection error, and so does a later one. A driver of your own must record `Disconnected` in `disconnect()` and `Connected` in `connect()` with `Lifecycle.setState()`. On PostgreSQL a `disconnect()` that arrives while a reconnect is inside `connect()` ends the new pool too. The other drivers do not stop that `connect()`, so let running statements finish before you dispose the `Orm`.
- MySQL and Postgres never retry inside `transaction()`: replaying one statement on a fresh connection would apply it outside the transaction.
- **A write whose answer was lost is not retried.** When the connection drops after the statement was sent, the server may have executed it, so MySQL and Postgres reject with `WriteOutcomeUnknown` (an `OrmException`). When you catch it, check whether the write happened before you repeat it, or put the write into `transaction()`, which the server rolls back when the connection is lost before the commit. A write that got no connection was not sent and is retried.
- A lock wait timeout (MySQL `ER_LOCK_WAIT_TIMEOUT`, 1205) and a deadlock (`ER_LOCK_DEADLOCK`, 1213) are not retried: the server answered the statement. The caller gets the error on the first attempt; the state, the pool and its session settings stay as they were. Retry lock contention in your own code if you need to, and retry the whole transaction after a deadlock.
- `SQLITE_BUSY` is in `RETRYABLE_ERROR_CODES`. `SqliteOrmDriver` retries it outside a transaction on the same handle, without reopening the database, up to `Resilience.MaxRetries` times with the same back-off; it never calls `connect()` and does not change the connection state. Each attempt first waits `sqlite3`'s own busy timeout (1000 ms), so with the defaults a statement whose lock is never released fails with `SQLITE_BUSY` after about 12 s (6 waits of 1 s plus 0.2 + 0.4 + 0.8 + 1.6 + 3.2 s of back-off). Inside a transaction it fails after one busy timeout. The driver's own `BEGIN`, `COMMIT` and `ROLLBACK` run outside the transaction's context and are retried the same way; a `COMMIT` that fails with `SQLITE_BUSY` leaves the transaction open, so running it again is safe. See [SQLite connection](../orm-sqlite/01-connection.md#errors).
- Pool gauges are published only on the probe tick. With `HealthCheckInterval: 0` they are never set unless code calls `Lifecycle.publishPoolMetrics()`.
- Gauge values are up to `HealthCheckInterval` ms old.
- `default` and alias entries share their driver, so a connection is labelled once, by its `Name`.
- Publishing a metric never throws and never fails a query or a probe, including for a driver built outside DI.

## Best practices

- Alert on `orm_connection_state == 0` and on a rising `orm_pool_waiting`; a slow `orm_pool_acquire_seconds` tail means `Pool.Max` is too small.
- Lower `HealthCheckInterval` when a restart of the database must be detected before the next request hits it.
- Keep `MaxRetries * MaxRetryDelay` below your request timeout, so a caller gets the error instead of a timeout.
- Use readable `Name` values: they become the `connection` label.
- Reuse `isRetryableErrorCode()` in your own jobs instead of matching error messages.

## Patterns and antipatterns

```ts
// Don't: retries every error, so a duplicate-key insert is replayed five times
for (let attempt = 0; attempt < 5; attempt++) {
  try { return await Invoice.insert(invoice); } catch { await delay(1000); }
}

// Do: retry only transport failures, with bounded backoff, and only a read:
// the server may have run an insert whose answer was lost
for (let attempt = 0; ; attempt++) {
  try { return await Invoice.get(id); }
  catch (err) {
    if (!isRetryableErrorCode(err) || attempt >= 3) throw err;
    await delay(backoffDelay(attempt, 200, 5000));
  }
}
```

```ts
// Don't: disables the probe, so the pool gauges stay empty
Resilience: { HealthCheckInterval: 0 }

// Do: keep the probe on, or publish yourself on your own schedule
Resilience: { HealthCheckInterval: 15000 }
```

## Examples

### List unhealthy connections for a readiness endpoint

```ts sample
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';

export async function unhealthyConnections(): Promise<string[]> {
  const orm = await DI.resolve(Orm);
  const unhealthy: string[] = [];

  for (const [name, driver] of orm.Connections) {
    if (driver.Lifecycle.State !== ConnectionState.Connected) {
      unhealthy.push(`${name}: ${driver.Lifecycle.State}`);
    }
  }

  return unhealthy;
}
```

### Retry a nightly invoice export on transport failures only

```ts sample
import { backoffDelay, isRetryableErrorCode } from '@spinajs/orm';
import { sleep } from '@spinajs/util';

export async function withTransportRetry<T>(job: () => Promise<T>, maxRetries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await job();
    } catch (err) {
      if (!isRetryableErrorCode(err) || attempt >= maxRetries) {
        throw err;
      }

      await sleep(backoffDelay(attempt, 200, 5000));
    }
  }
}
```

### Read the pool-waiting gauge without the HTTP endpoint

```ts sample
import { DI } from '@spinajs/di';
import { ORM_METRIC_POOL_WAITING } from '@spinajs/orm';
import { Metrics } from '@spinajs/telemetry-common';

export async function poolWaitingLines(): Promise<string[]> {
  const metrics = DI.get(Metrics) ?? DI.resolve(Metrics);
  const exposition = await metrics.render();

  return exposition.split('\n').filter((line) => line.startsWith(`${ORM_METRIC_POOL_WAITING}{`));
}
```

## Related

- [Connections](01-connections.md): where the probe starts and `Pool.*` is configured.
- [Transactions](08-transactions.md): why statements inside a transaction are not retried.
- [`@spinajs/orm-mysql`](../orm-mysql/README.md): retryable `fatal` errors and pool bookkeeping.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md): the read-handle pool behind `orm_pool_size`.
- [`@spinajs/orm-postgres`](../orm-postgres/01-connection-and-pooling.md): the `pg` pool.
- [`@spinajs/orm-sql`](../orm-sql/07-adding-a-sql-dialect.md): implementing `poolMetrics()` in a new driver.
