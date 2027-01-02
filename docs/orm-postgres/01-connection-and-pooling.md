# Connection

`PostgresOrmDriver` opens one `pg.Pool` per configured connection, pins the connection's schema on every pooled client, and retries statements that failed on a dead transport. Use this page to configure a PostgreSQL connection and to read its health and pool state.

## How it works

1. **Resolve.** `Orm.createConnections()` resolves the class registered under the entry's `Driver` string, `orm-driver-postgres`, with the entry as the constructor argument. The DI container then calls `PostgresOrmDriver.resolve()`, which runs `OrmDriver.resolve()` and `SqlDriver.resolve()` and registers the PostgreSQL dialect in the driver's own child container (see [Extending the driver](06-extending-the-driver.md#what-the-driver-registers)).
2. **Connect.** `Orm` calls `PostgresOrmDriver.connect()`:
   1. `connect()` creates `new pg.Pool(this.poolConfig())`. `poolConfig()` merges `Pool.*` over the defaults with `Lifecycle.resolvedPoolOptions()` and returns `{ host, user, password, port, database, max, min, idleTimeoutMillis, connectionTimeoutMillis, options, types, Client }`: `options` carries `-c TimeZone=UTC`, `types` parses `timestamp` and `date` as UTC, and `Client` is a `pg.Client` subclass that keeps its backend's cancel key (see [Important behaviour](#important-behaviour)).
   2. It adds an `error` listener to the pool that logs `postgres pool connection error for <Name>` at `warn`. Without it, an idle client dying between checkouts would crash the process.
   3. It adds a `connect` listener that gives every new pooled client an `error` listener of its own, so a checked-out client whose socket dies does not crash the process (the statement in flight rejects instead), and, when `Options.Schema` is set, runs `SET search_path` to the schema, or the listed schemas in order, on it.
   4. It takes one client and releases it, which verifies the server address and credentials.
   5. It makes the pool the driver's `Pool` and sets the state to `Connected`. On any error it ends the new pool, keeps the one the driver already had and re-throws; `Orm` wraps the error in `OrmException('Failed to connect to database for connection <Name> ...')`.
3. **Execute.** Every statement goes through `PostgresOrmDriver.executeOnDb(stmt, params, context)`:
   1. The inherited `toDriverParams()` writes `Date` and luxon `DateTime` bindings through the connection's `DatetimeValueConverter` (ISO 8601 in UTC); other values pass as given. `Lifecycle.withReconnect()` wraps the attempt; see [Retries](#retries).
   2. `_executeOnDbOnce()` rewrites `?` placeholders to `$1..$n` with `toDriverStatement()` (see [Quoting and parameters](05-quoting-and-parameters.md)).
   3. Inside a transaction it runs on the transaction's client. Outside, it takes a client with `Pool.connect()`, records the wait in the `orm_pool_acquire_seconds` histogram, runs the query and releases the client.
   4. It shapes the result by `QueryContext`: `{ RowsAffected }` for `Update` and `Delete`; `{ RowsAffected, LastInsertId: 0, Returning: rows }` for `Insert`, `Upsert` and `InsertReturning`; the row array for everything else.
   5. A failure goes through `mapPostgresError(err, { Host, User, Name }, stmt, params)`, which picks the error class by SQLSTATE; see [Errors](#errors). The `pg` error, with its SQLSTATE `code`, is the `inner` error.
4. **Probe.** `Orm` starts the health check after connecting. Each tick calls `ping()`, which runs `SELECT 1` once, without `Lifecycle.withReconnect()`, and resolves `true` or `false`.
5. **Disconnect.** `disconnect()` stops the health check, sets the state to `Disconnected`, ends the pool and sets `Pool` to `null`.

```mermaid
sequenceDiagram
  participant Orm
  participant D as PostgresOrmDriver
  participant P as pg.Pool
  participant S as PostgreSQL
  Orm->>D: resolve 'orm-driver-postgres' with the connection entry
  D->>D: resolve(): register dialect in D.Container
  Orm->>D: connect()
  D->>P: new pg.Pool(options)
  D->>P: connect() and release(): verify the link
  D->>S: SET search_path to the schema, or the listed schemas in order (when Options.Schema is set)
  Orm->>D: Lifecycle.startHealthCheck()
  Orm->>D: execute(builder)
  D->>P: connect() (acquire, timed)
  P->>S: query($1..$n, params)
  S-->>D: rows
  D->>P: release()
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | required | `orm-driver-postgres`, or the string of a [driver subclass](06-extending-the-driver.md) | Selects `PostgresOrmDriver`. |
| `db.Connections[].Name` | `string` | required | unique name | Connection name for `@Connection(...)`, `Orm.Connections` and log fields. |
| `db.Connections[].Host` | `string` | `pg` default | | Server host, passed as `host`. |
| `db.Connections[].Port` | `number` | `pg` default | | Server port, passed as `port`. |
| `db.Connections[].User` | `string` | `pg` default | | Role name, passed as `user`. |
| `db.Connections[].Password` | `string` | `pg` default | | Password, passed as `password`. |
| `db.Connections[].Database` | `string` | `pg` default | | Database the pool connects to. Not used to qualify table names; see [Table references](03-queries-and-inserts.md#table-references). |
| `db.Connections[].Options.Schema` | `string \| string[]` | unset | a schema name, or several in lookup order | Sets `search_path` on every pooled client. One name is also the schema `schema().tableInfo()` reads and the qualifier of a joined table. With a list, `tableInfo()`, `tableIndexes()` and `tableForeignKeys()` read the first schema of the list that has the table, and no table is qualified: the path resolves it. Unset: `search_path` is the server default and `tableInfo()` reads `public`. |
| `db.Connections[].Options.CancelAbandonedStatements` | `boolean` | `true` | `true`, `false` | `false`: a statement outside a transaction that got no answer from the server (`pg`'s `query_timeout`) is not cancelled on the server; see [Important behaviour](#important-behaviour). |
| `db.Connections[].Pool.Max` | `number` | `10` | `>= 1` | Passed as `max`. |
| `db.Connections[].Pool.Min` | `number` | `0` | `>= 0` | Passed as `min`: how many idle clients stay open past `IdleTimeout`. The pool opens none in advance. |
| `db.Connections[].Pool.IdleTimeout` | `number` | `30000` | ms | Passed as `idleTimeoutMillis`. |
| `db.Connections[].Pool.AcquireTimeout` | `number` | `10000` | ms | Passed as `connectionTimeoutMillis`: how long a query waits for a client. |
| `db.Connections[].Resilience.*` | object | see [Observability and resilience](../orm/13-observability-and-resilience.md#configuration) | | Health-check interval and retry backoff. |
| `db.Connections[].Migration.*` | object | see [Connections](../orm/01-connections.md#configuration) | | Migration boot check (`Check`), migration table and transaction mode. See [Migrations](../orm/10-migrations.md#configuration). |

`pg` default: a key that is not set reaches `pg` as `undefined`, and `pg` falls back to its own default (the matching `PG*` environment variable, then its built-in value).

Not read by this driver: `Encoding`, `SSH`, and every key of `Options` other than `Schema` and `CancelAbandonedStatements`.

```ts
this.Config = _.merge(this.Config, {
  db: {
    DefaultConnection: 'main',
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-postgres',
        Host: 'db.internal',
        Port: 5432,
        User: 'shop',
        Password: process.env.DB_PASSWORD,
        Database: 'shop',
        Options: { Schema: 'sales' },
        Pool: { Min: 2, Max: 20, IdleTimeout: 30000, AcquireTimeout: 5000 },
        Resilience: { HealthCheckInterval: 15000, MaxRetries: 3 },
      },
    ],
  },
});
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Connection driver | `'orm-driver-postgres'`, `@NewInstance()`: one instance per connection entry, resolved by `Orm` at boot | `PostgresOrmDriver` | none shipped | Subclass and register under `orm-driver-postgres` (every connection) or a new string (one connection). See [Extending the driver](06-extending-the-driver.md). |
| `poolConfig()` | protected method of the driver | the `pg.PoolConfig` built from the keys above, with `options` and `types` | | Override in a subclass and spread `super.poolConfig()` to add `pg.Pool` options, e.g. TLS. See [Connect over TLS](06-extending-the-driver.md#connect-over-tls-with-a-private-ca). |
| `connect()` | method of the driver | creates the pool from `poolConfig()`, verifies it, pins `search_path` | | Override only to change the connect sequence itself. |
| `openDedicatedClient(applicationName?)` | public method of the driver | a connected `pg.Client` outside the pool, with the pool's options and `search_path`; a pool reconnect leaves it alone. The caller ends it with `client.end()` | | Use it for work that needs one session, such as a session advisory lock; see [Locks](08-row-security-session-settings-and-locks.md#locks). Statements on it bypass the ORM: no session settings, no error mapping, no query log. |
| `mapPostgresError(err, driver, query, bindings)` | exported function, called by `_executeOnDbOnce()` | SQLSTATE `23xxx` to `UniqueViolation` / `ConstraintViolation`, `22xxx` to `DataException`, `55P03` to `LockTimeout`, else `OrmException` | | Call it from an `executeOnDb()` override that sends statements itself. |
| `isTransportError(err)` | protected engine hook of the driver, asked by `isRetryableError(err)` | base transport codes plus PostgreSQL connection SQLSTATEs | | Override to retry more codes. See [Retry when the server is out of connections](06-extending-the-driver.md#retry-when-the-server-is-out-of-connections). |
| `poolMetrics()` | method of the driver | `pg.Pool` counters | | Override only for a pool that is not `pg.Pool`. |
| Type parsers | `utcTypeParser(oid, format?)`, exported; the pool's `types` | `parseUtcTimestamp(text)` for `timestamp`, `parseUtcDate(text)` for `date` and both for their arrays; every other type as `pg` parses it | | Give `{ getTypeParser: utcTypeParser }` as `types` to a `pg` client of your own, so it reads what the pool reads. In `poolConfig()`, wrap it to parse one more type. |
| Search path | `searchPathOf(options)`, `hasSearchPathList(options)`, `searchPathSql(path)`, `IPostgresDriverOptions`, exported | the schemas of `Options.Schema` in order (`undefined` for none), whether they were given as a list, and the quoted value for `SET search_path TO` | | Call them in a subclass that opens its own clients. |
| Dialect profile | `POSTGRES_SQL_DIALECT` (exported), attached with `@SqlDialect()` | the SQL grammar and the JavaScript type of each column family, read by the raw SQL checks | | Pass a changed copy to `@SqlDialect()` on a subclass that parses types differently; see [Adding a SQL dialect](../orm-sql/07-adding-a-sql-dialect.md). |

## Retries

`executeOnDb()` runs every statement through `Lifecycle.withReconnect()`. It re-runs a statement when `isRetryableError()` says the connection failed: a read always, a write only while it has no client yet, so was not sent.

> [!WARNING]
> A connection can die after the server ran the statement and before its answer arrived. The driver cannot tell the two cases apart, so such a write is not sent again: `executeOnDb()` rejects with `WriteOutcomeUnknown` (an `OrmException` from `@spinajs/orm`) whose `inner` is the lost connection. When you catch it, check whether the write happened before you repeat it, or put the write in `transaction()`.

A read is a statement of a select builder, `SHOW`, the plan query of `explain()`, or raw SQL that is one `SELECT` or a `WITH` that changes no data. A raw write through `executeSql()` counts as a write. A `SELECT` that calls a function with side effects counts as a read and can run twice.

A statement that carries [session settings](08-row-security-session-settings-and-locks.md#session-settings) runs in a transaction of its own, so it is not retried.

`PostgresOrmDriver.isRetryableError(err)`:

1. Returns `false` inside a transaction. The connection carried uncommitted state; replaying the statement on a new connection would apply it outside the transaction. Returns `false` also for a write that was sent and got no answer.
2. Returns `true` for the base transport codes (`ECONNRESET`, `ECONNREFUSED`, ...; see [Observability and resilience](../orm/13-observability-and-resilience.md#retry-on-transport-failure)).
3. Returns `true` when the error, or one of up to 5 wrapped `inner` / `cause` errors, carries one of these SQLSTATE codes:

| Code | Meaning |
| --- | --- |
| `08000`, `08001`, `08003`, `08004`, `08006`, `08007` | Connection exception class. |
| `57P01` | Administrator shutdown. |
| `57P02` | Crash shutdown. |
| `57P03` | Cannot connect now (server starting or shutting down). |

Between attempts `Lifecycle.withReconnect()` waits with exponential backoff and calls `connect()`.

## Streaming rows

`executeStreamOnDb(stmt, params, { batchSize })` is the cursor behind [`stream()`](../orm/20-streams.md) outside a transaction and without session settings. It takes a client from the pool, opens a `pg-cursor` with the pool's type parsers and fetches `batchSize` rows at a time. Taking the client is retried as above; a read never is, because rows were already handed out. Leaving the loop early closes the cursor and returns the client. After a failed read or a lost connection the client is destroyed. `supportedFeatures().streaming` is `true` only while the pool is a `pg.Pool`.

## Pool metrics

`poolMetrics()` reads `pg.Pool`'s own counters:

| Field | Source |
| --- | --- |
| `Size` | `Pool.totalCount` |
| `InUse` | `Pool.totalCount - Pool.idleCount`, at least `0` |
| `Waiting` | `Pool.waitingCount` |

All three are `0` before `connect()` and after `disconnect()`. The health check publishes them as gauges; see [Observability and resilience](../orm/13-observability-and-resilience.md#published-metrics).

## Errors

`mapPostgresError()` turns a failed statement into one of five `@spinajs/orm` errors, by the SQLSTATE in the `pg` error's `code`:

| SQLSTATE | Thrown | Fields |
| --- | --- | --- |
| `23505` | `UniqueViolation` (extends `ResourceDuplicated`, not `OrmException`) | `table`, `constraint` from the `pg` error; `columns` parsed from its `detail` (`Key ("Email", tenant)=(...)` gives `['Email', 'tenant']`) |
| `23502` | `ConstraintViolation`, `kind: 'not_null'` | `table`, `constraint`, `columns: [column]` |
| `23503` | `ConstraintViolation`, `kind: 'foreign_key'` | same |
| `23514` | `ConstraintViolation`, `kind: 'check'` | same |
| any other `23xxx` | `ConstraintViolation`, `kind: 'other'` | same |
| `22xxx` (a value the type cannot take: out of range, too long, malformed) | `DataException` (extends `OrmException`) | `driver`, `query`, `bindings` |
| `55P03` (a lock not granted within `lock_timeout`, or `NOWAIT`) | `LockTimeout` (extends `OrmException`) | `driver`, `query`, `bindings` |
| anything else | `OrmException('Error executing orm command ', { Host, User, Name }, stmt, params, err)` | `driver`, `query`, `bindings` |

A write outside a transaction that got no answer from the server is not mapped: the driver throws `WriteOutcomeUnknown` (extends `OrmException`) in its place, see [Retries](#retries).

In every case the `pg` error is `inner`, and `UniqueViolation` and `ConstraintViolation` keep its message.

## Migration lock

The driver registers `PostgresMigrationLock` as the migration run lock ([Locking](../orm/31-running-migrations.md#locking)).

1. It takes `pg_try_advisory_lock(k1, k2)`, polled, where `(k1, k2)` is `advisoryKeyPair(migrationLockKey(driver, table))`. It runs on a `pg.Client` of its own from `openDedicatedClient()`, outside the pool, with the pool's settings and `search_path`, `application_name` `spinajs-migration-lock:<Name>`, and on postgres 14+ `idle_session_timeout = 0`, so a long migration does not idle it out. While held it is queried every `min(StaleAfter / 3, 30 s)`.
2. It writes no lock-table row. A process that takes only the row, such as one with `Migration.Lock.Mode: 'table'`, is not kept out: use one mode for all processes.
3. Before each migration it checks `pg_locks` on that client. If the backend was terminated, the run stops with `MigrationLockLostException`.
4. Advisory locks belong to a session. PgBouncer in transaction pooling mode does not keep one, so set `Migration.Lock.Mode: 'table'` there: under `'auto'` the lock lands on one server connection, its checks run on others, and the run fails with `MigrationLockLostException` while the lock stays on that pooled server connection. Two runs can also land on one server connection: both get the lock, and both start the first migration.

To see a holder:

```sql
SELECT l.pid, a.application_name, l.classid::int AS k1, l.objid::int AS k2, l.granted
FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.locktype = 'advisory' AND l.objsubid = 2;
```

## Important behaviour

- `search_path` is a session setting. The driver sets it per pooled client through the pool's `connect` event. The `SET` is not awaited there; `pg` queues it ahead of the first query on that client.
- With one name in `Options.Schema`, a failed `SET search_path` on a new client is logged at `warn` (`could not set search_path to <Schema> for <Name>`) and the client is still used, with the server's default `search_path`.
- `Options.Schema` is quoted as an identifier: `Schema: 'Sales'` sets `search_path` to the case-sensitive schema `"Sales"`, not `sales`.
- With a list as `Options.Schema`, a new client whose `SET search_path` fails is ended instead of used: on the server's default path a statement would read other schemas than the list names. 
- A schema named in a list is not created and need not exist: PostgreSQL skips a missing schema of the path silently.
- `ping()` takes a client from the pool. With every client checked out, a probe waits up to `Pool.AcquireTimeout` and then reports the connection unhealthy.
- Every reconnect, from `Lifecycle.withReconnect()` or from a failed health probe, calls `connect()`, which opens a new `pg.Pool` and only then replaces the previous one. Statements and transactions that run on the previous pool finish there, and callers that wait for one of its clients still get one; then it ends. Until that moment the server can see up to twice `Pool.Max` connections. When the new pool cannot connect, the driver keeps the previous one. After `disconnect()` there is no pool: a statement fails with code `08003` and `transaction()` rejects with an `OrmException` (`connection <Name> is not connected`). A `disconnect()` while the first `connect()` or a reconnect still opens its pool ends that pool too, and that `connect()` rejects.
- `pg` returns `NUMERIC`, `DECIMAL` and `BIGINT` values, `COUNT(*)` included, as strings. `ResponseSchemaTypes` declares this for JSON Schema generation; see [Queries and inserts](03-queries-and-inserts.md#response-types).
- Every pooled session runs with `TimeZone=UTC`, so `now()`, `date_trunc()` and the text of a `timestamptz` are UTC. The pool passes `pg` its own `options`, which makes `pg` ignore the `PGOPTIONS` environment variable, so the driver puts `PGOPTIONS` in front: `PGOPTIONS='-c statement_timeout=5000'` gives `options: '-c statement_timeout=5000 -c TimeZone=UTC'`. `-c TimeZone=UTC` comes last and wins over a `TimeZone` in `PGOPTIONS`.
- Bound a statement's run time on the server: `PGOPTIONS='-c statement_timeout=5000'` or `ALTER ROLE <user> SET statement_timeout = '5s'`. `pg`'s `query_timeout` only stops waiting: the server goes on running the statement, and a write it makes still commits although the caller got an error. Outside a transaction the driver destroys a client whose statement got no answer from the server (such a timeout), so the next statement does not queue behind it, and sends the server a cancel request for that statement (PostgreSQL's CancelRequest with the backend's process id and secret key, on a short connection of its own, to the client's host and port), so its backend stops and a write it was making rolls back. The same holds for a stream whose read fails without a server answer. The cancel is best effort and not awaited: it waits at most `Pool.AcquireTimeout` for the server (5 s when that is 0), a failure is logged at `debug`, and the caller still gets the timeout. When the server sent no usable cancel key, the first statement abandoned on such a client logs one `warn` per process (`abandoned statements on <Name> will not be cancelled on the server: <reason>`) and nothing is sent. `Options.CancelAbandonedStatements: false` turns it off.
- What the cancel does not cover: a statement inside a transaction (the client stays with the transaction); a pooler such as PgBouncer: the driver closes the client's connection before the cancel arrives, so a pooler has no client left to forward it for; a server or proxy that requires TLS: the cancel is a plain-TCP CancelRequest, sent before any TLS as `pg`'s own, which a TLS-terminating proxy (a cloud gateway, `stunnel`) or a server that refuses non-SSL connections drops; a custom `stream` in `poolConfig()` (a cloud connector, an SSH or SOCKS tunnel): the cancel connects straight to the client's `host` and `port`; a Unix-socket host (`<host>/.s.PGSQL.<port>`, the path `pg` uses, not tested); a cancel key that is not two 32-bit integers, as longer keys of a newer protocol would be (no cancel, the `warn` above); and a statement that finished before the cancel arrived, whose write has committed. In those cases the abandoned statement runs to its end, its backend busy beside the pool's replacement: one server connection the pool does not count per such statement, so repeated timeouts can take the server past `Pool.Max` up to its `max_connections`. Keep `statement_timeout` below `query_timeout`, so the server cancels a slow statement before the client gives up on it: that stays the first line. On PostgreSQL 14 and later, `-c client_connection_check_interval=1000` in `PGOPTIONS` also ends such a statement about a second after its client is destroyed.
- The pool parses `timestamp` (without time zone) as UTC, the wall clock the datetime converter writes into such a column, and `date` as UTC midnight; the elements of a `timestamp[]` and a `date[]` are parsed the same way. The global `pg.types` registry is not touched. PGlite uses the same parsers.
- Constraint failures reach the caller as `UniqueViolation` or `ConstraintViolation`, refused values as `DataException`, a lock not granted in time as `LockTimeout`, every other database error as `OrmException`; see [Errors](#errors) and [Duplicate keys](../orm/17-sql-helpers.md#duplicate-keys). Read any other SQLSTATE from `inner.code`, e.g. `40001` for a serialization failure.

## Best practices

- Size `Pool.Max` against the server's `max_connections`; every process opens its own pool per connection entry.
- Set `Options.Schema` when the tables live outside `public`. Unqualified table names, `schema().tableExists()` and `schema().tableInfo()` then all look in the same schema.
- Configure TLS and session options through `PGSSLMODE` and `PGOPTIONS`, which `pg` reads when it opens a connection, or through a [driver subclass](06-extending-the-driver.md#connect-over-tls-with-a-private-ca) when you need certificates.
- Route query logs by the logger `orm-driver-<Name>`; see [`SqlDriver`](../orm-sql/01-sql-driver.md#configuration).

## Patterns and antipatterns

```ts
// Don't: Options is not passed to pg.Pool; `ssl` and `statement_timeout` are silently ignored
{ Name: 'main', Driver: 'orm-driver-postgres', Host: 'db', Database: 'shop', Options: { ssl: true, statement_timeout: 5000 } }

// Do: pg reads these environment variables when it opens each connection
process.env.PGSSLMODE = 'require';
process.env.PGOPTIONS = '-c statement_timeout=5000';
```

```ts
// Don't: reads the SQLSTATE from the wrapper; the driver's errors have no code
catch (err) { if ((err as any).code === '23505') { /* ... */ } }

// Do: match the error class the driver maps the SQLSTATE to
catch (err) { if (err instanceof UniqueViolation) { /* ... */ } }
```

## Examples

### Run every connection of a multi-tenant service in its own schema

```ts sample
import '@spinajs/orm-postgres';
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

const TENANTS = ['acme', 'globex'];

export class TenantConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        Connections: TENANTS.map((tenant) => ({
          Name: `tenant-${tenant}`,
          Driver: 'orm-driver-postgres',
          Host: process.env.DB_HOST ?? '127.0.0.1',
          Port: Number(process.env.DB_PORT ?? 5432),
          User: process.env.DB_USER ?? 'app',
          Password: process.env.DB_PASSWORD ?? '',
          Database: 'saas',
          // every client of this pool resolves unqualified tables in the tenant's schema
          Options: { Schema: tenant },
          Pool: { Max: 5 },
        })),
      },
    });
  }
}
```

### Report pool saturation for a readiness endpoint

```ts sample
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';

export async function postgresReadiness(): Promise<{ ready: boolean; waiting: number; inUse: number; size: number }> {
  const orm = await DI.resolve(Orm);
  const driver = orm.Connections.get('main')!;
  const pool = driver.poolMetrics();

  return {
    ready: driver.Lifecycle.State === ConnectionState.Connected && pool.Waiting === 0,
    waiting: pool.Waiting,
    inUse: pool.InUse,
    size: pool.Size,
  };
}
```

### Detect a unique violation on insert

```ts sample
import { DI } from '@spinajs/di';
import { Orm, UniqueViolation } from '@spinajs/orm';

export async function registerEmail(email: string): Promise<'created' | 'taken'> {
  const orm = await DI.resolve(Orm);
  const driver = orm.Connections.get('main')!;

  try {
    await driver.insert().into('subscribers').values({ email });
    return 'created';
  } catch (err) {
    // SQLSTATE 23505; err.columns is ['email'], parsed from the pg error's detail
    if (err instanceof UniqueViolation) {
      return 'taken';
    }
    throw err;
  }
}
```

## Related

- [Connections](../orm/01-connections.md): every connection key and how `Orm` opens connections.
- [Observability and resilience](../orm/13-observability-and-resilience.md): health probe, retry backoff, connection states and pool gauges.
- [`SqlDriver`](../orm-sql/01-sql-driver.md): the execute pipeline and query logging this driver inherits.
- [Transactions](02-transactions.md): how a transaction pins one pooled client.
- [Row security, session settings and locks](08-row-security-session-settings-and-locks.md): policies, the settings they read, advisory locks.
- [Extending the driver](06-extending-the-driver.md): override `connect()`, `isTransportError()` or `executeOnDb()`.
