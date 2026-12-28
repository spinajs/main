# Connection

`MySqlOrmDriver` connects `@spinajs/orm` to MySQL or MariaDB through a `mysql2` connection pool. Select it with `Driver: 'orm-driver-mysql'` on a connection; subclass it to change how it connects, retries or reflects tables.

## How it works

1. **Registration.** Importing `@spinajs/orm-mysql` runs `@Injectable('orm-driver-mysql') @NewInstance()` on `MySqlOrmDriver`: the class is registered in the root container under the string `orm-driver-mysql` and under itself.
2. **Resolve.** `Orm.createConnections()` reads `db.Connections`, checks `Container.hasRegistered(c.Driver)`, and resolves `orm-driver-mysql` with the connection entry. `OrmDriver`'s constructor merges the entry into `Options`.
3. **Dialect.** The container calls `MySqlOrmDriver.resolve()`: `OrmDriver.resolve()` creates the `orm-driver-<Name>` logger and the child container `this.Container`, `SqlDriver.resolve()` registers the shared SQL classes, and `MySqlOrmDriver.resolve()` registers the MySQL dialect. See [Extending the driver](08-customizing-the-dialect.md#what-mysqlormdriverresolve-registers).
4. **Connect.** `Orm` calls `connect()`. `openPool()` builds a `mysql2` pool from `poolConfig()` (`Options`, then `Host`, `User`, `Password`, `Port`, `Database`, `Encoding`, the resolved `Pool.*` values and the `timezone` of the connection's `TimeZone`), pins the session zone of every new connection with `pinSessionZone()` when `TimeZone` is not `SYSTEM` (eg. `SET time_zone = '+00:00'`), and proves the link by taking one connection with `acquire()` and releasing it. `connect()` then makes the pool `this.Pool` and sets `State` to `Connected`. A pool it replaces (a reconnect) is ended once every connection it lent out is back. A failed test connection, including a failed `SET time_zone`, ends the new pool, keeps the previous one and rejects; on the first connect `Orm` then calls `disconnect()` and throws `OrmException('Failed to connect to database for connection <Name> ...')`.
5. **Health probe.** `Orm` calls `Lifecycle.startHealthCheck()`. Every `Resilience.HealthCheckInterval` ms, `ping()` runs `SELECT 1` once, outside the retry loop. A failed probe sets `Degraded` and calls `connect()` again.
6. **Execute.** An awaited builder calls `SqlDriver.execute()`, which compiles and calls `MySqlOrmDriver.executeOnDb(stmt, params, context)`:
   1. `toDriverParams()` writes every `Date` or luxon `DateTime` parameter through the connection's `DatetimeValueConverter`, so raw SQL binds datetimes as model writes do.
   2. `Lifecycle.withReconnect()` wraps the attempt.
   3. Inside a transaction, the statement runs on the transaction's own connection. See [Transactions](03-transactions.md).
   4. Otherwise `acquire()` takes a connection with `Pool.getConnection()` and waits until its `SET time_zone` has answered, if one was sent. A connection whose `SET` failed is destroyed and the statement fails with `could not set the session time zone of connection <Name> to <zone>: ...`. The wait is recorded in the `orm_pool_acquire_seconds` histogram through `Lifecycle.observeAcquireSeconds()`.
   5. `connection.query(stmt, params)` runs with `?` placeholders, which `mysql2` replaces with escaped literals before it sends the text; the connection is released exactly once, also when `query()` throws synchronously.
   6. The result is shaped by `QueryContext` (table below).
7. **Errors.** `mapMySqlError()` turns every `mysql2` error into an ORM error (see [Errors](#errors)). `Lifecycle.withReconnect()` retries it only when `isRetryableError()` says the transport died. See [Retries](#retries).

| `QueryContext` | `executeOnDb()` resolves with |
| --- | --- |
| `Update`, `Delete` | `{ RowsAffected }` from `OkPacket.affectedRows`. `mysql2` connects with the `FOUND_ROWS` flag, so an update counts the rows it matched, also those that already held the new values |
| `Insert`, `Upsert` | `{ RowsAffected, LastInsertId, Returning: [], AutoIncrementStep }` from `OkPacket.affectedRows`, `OkPacket.insertId` and the connection's `auto_increment_increment` when known ([Inserts and generated keys](04-inserts-and-generated-keys.md#the-step-of-a-connection)) |
| anything else (`Select`, `Schema`, `Transaction`, ...) | the raw `mysql2` result: the row array for a select |

```mermaid
sequenceDiagram
  participant B as Query builder
  participant D as MySqlOrmDriver
  participant P as mysql2 Pool
  B->>D: execute(builder)
  D->>D: toDB(), logQuery()
  D->>D: Lifecycle.withReconnect(_executeOnDbOnce)
  D->>P: acquire(): getConnection()
  P-->>D: connection, once its SET time_zone answered (wait observed as orm_pool_acquire_seconds)
  D->>P: connection.query(stmt, params)
  P-->>D: rows or OkPacket
  D->>P: connection.release()
  D-->>B: rows, or { RowsAffected, LastInsertId, Returning }
```

### Retries

- `executeOnDb()` retries on a transport failure only: a read always, a write only while it has no connection yet, so was not sent.
- A connection lost while a statement runs (`ECONNRESET`, `PROTOCOL_CONNECTION_LOST`) does not say whether the server applied it, so a write is not sent again: `executeOnDb()` rejects with `WriteOutcomeUnknown` (an `OrmException` from `@spinajs/orm`) whose `inner` is the lost connection. When you catch it, check whether the write happened before you repeat it, or run the write inside [`transaction()`](03-transactions.md), where the server rolls a lost transaction back.
- A read is a statement of a select builder, `SHOW`, the plan query of `explain()`, or raw SQL that is one `SELECT` or a `WITH` that changes no data. A raw write through `executeSql()` counts as a write. A `SELECT` that calls a function with side effects counts as a read and can run twice.
- A row stream (`builder.stream()`, `executeStreamOnDb()`) is not retried. It holds one pooled connection until it is read to the end; a stream left before that destroys its connection.
- `isRetryableError()` returns `false` inside a transaction: replaying one statement on a new connection would apply it outside the transaction.
- It also returns `false` for a write that was sent and got no answer. An error the server answered with is not one of these, so an override decides about it.
- For any other failure outside a transaction it returns `true` for the shared codes of `isRetryableErrorCode()` from `@spinajs/orm`: `ECONNRESET`, `ECONNREFUSED`, `EPIPE`, `ETIMEDOUT`, `EHOSTUNREACH`, `ENETUNREACH`, `ENOTFOUND`, `PROTOCOL_CONNECTION_LOST`, `PROTOCOL_SEQUENCE_TIMEOUT`, `PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR`, `PROTOCOL_ENQUEUE_AFTER_QUIT`, `ER_CON_COUNT_ERROR`.
- It also returns `true` for any error whose `fatal` flag is `true`. `mysql2` marks connection-level failures fatal. The `inner` / `cause` chain is walked up to 5 levels.
- A lock wait timeout (`ER_LOCK_WAIT_TIMEOUT`, 1205) and a deadlock (`ER_LOCK_DEADLOCK`, 1213) are server answers, not transport failures. `executeOnDb()` rejects on the first attempt: a lock wait after one `innodb_lock_wait_timeout`, a deadlock as soon as InnoDB detects it. It does not reconnect, and the pool keeps its connections and their session settings.
- Between attempts `Lifecycle.withReconnect()` waits `RetryDelay * 2^attempt` ms (capped at `MaxRetryDelay`) and calls `connect()`. See [Observability and resilience](../orm/13-observability-and-resilience.md).

### Errors

`mapMySqlError(err, { Host, User, Name }, stmt, params)` (exported) reads the `mysql2` error's `errno`:

| `errno` / `code` | Thrown | Filled fields |
| --- | --- | --- |
| `1062` / `ER_DUP_ENTRY` | `UniqueViolation` | `constraint`, and on MySQL 8 `table`, from the `for key '...'` part of the message (`table.key` on 8.0, `key` on 5.7) |
| `1048`, `1364` | `ConstraintViolation`, `kind: 'not_null'` | `columns` from `Column '...'` / `Field '...'` |
| `1451`, `1452` | `ConstraintViolation`, `kind: 'foreign_key'` | `constraint` from `` CONSTRAINT `...` `` |
| `3819` | `ConstraintViolation`, `kind: 'check'` | `constraint` from `Check constraint '...'` |
| SQLSTATE class `22` (out of range, too long, not a number), `1525` | `DataException`, an `OrmException` | |
| no answer from the server to a write outside a transaction | `WriteOutcomeUnknown`, an `OrmException`; thrown by the driver, not by `mapMySqlError()` ([Retries](#retries)) | |
| anything else | `OrmException('Error executing orm command ', { Host, User, Name }, stmt, params, err)` | |

The `mysql2` error is `inner` on every one of them. `UniqueViolation`, `ConstraintViolation` and `DataException` come from `@spinajs/orm`, so code that catches them runs unchanged on every driver. None of them is retried.

### Login without TLS

MySQL 8 accounts log in with `caching_sha2_password` unless they were created otherwise. On a connection without TLS, `mysql2` encrypts the password with the RSA public key of the server. Since 3.26.0 it does not ask the server for that key on its own: anyone on the network path can answer with a key of their own and recover the password. `connect()` then rejects with `Server requested authentication using caching_sha2_password, which needs the server's RSA public key ...`.

The server remembers a login that worked and accepts the next ones without the key, until a restart or `FLUSH PRIVILEGES`. So the error can first appear after a restart of the server, with nothing changed in the application.

Choose one of these in `Options` of the connection:

| `Options` | Use it for | What it protects |
| --- | --- | --- |
| `ssl: { ca: '<PEM>', verifyIdentity: true }` | every server reached over a network | The password and all data. Without `verifyIdentity`, `mysql2` accepts any certificate of the same authority, whatever host it names. The certificate MySQL makes for itself names no host, so only a certificate of your own passes that check |
| `serverPublicKey: '<PEM>'` | a server without TLS | The password only: statements and rows travel in plain text. Read the key on the server itself with `mysql -N -r -e "SHOW STATUS LIKE 'Caching_sha2_password_rsa_public_key'"`, not over the connection you want to protect |
| `allowPublicKeyRetrieval: true` | a development database on the same machine | Nothing against an attacker on the network path |

**Warning:** `allowPublicKeyRetrieval` on a connection that crosses a network gives the password to whoever can answer in the server's place. The driver never turns it on by itself. In configuration shared by all environments, bind it to the host:

```ts
{ Name: 'shop', Driver: 'orm-driver-mysql', Host: process.env.DB_HOST, Options: { allowPublicKeyRetrieval: process.env.DB_HOST === '127.0.0.1' } }
```

A `mysql2` older than 3.26.0 fetches the key without asking and ignores `serverPublicKey` and `allowPublicKeyRetrieval` with an `Ignoring invalid configuration option` message.

### Dates and time zone

The connection's `TimeZone` option sets one zone for every layer that reads or writes a datetime. `mySqlSessionZone(option, connectionName)` (exported) reads it into `driver.SessionZone`, an `IMySqlSessionZone`: `Session` is what `SET time_zone` sends (`null` for `SYSTEM`), `Driver` the `mysql2` `timezone`, `Wall` the luxon zone of the stored wall clock.

| `TimeZone` | Session (`SET time_zone`) | `mysql2` `timezone` | `DATETIME` text written and read as | `driver.clock().now()` |
| --- | --- | --- | --- | --- |
| `UTC` (default, also when unset), `Z`, `+00:00` | `+00:00` | `Z` | the UTC wall clock | `UTC_TIMESTAMP(3)` |
| `SYSTEM` | not sent: the server's own zone | `local` | the wall clock of the node process | `NOW(3)` |
| an offset `±HH:MM`, eg. `+02:00` | the offset | the offset | the wall clock at that offset | `NOW(3)` |

- Without `TimeZone` a connection runs in UTC. Rows read back as the same instants in any process zone and with any server zone, and processes in different zones agree on every stored value.
- `SYSTEM` is opt-in, for a schema whose views, events or raw SQL compute local dates: `FROM_UNIXTIME()`, `NOW()` and `DATE()` in SQL then agree with the dates the application writes. It costs consistency: every process writes its own wall clock without an offset, so the node processes and the MySQL server must all run in one zone. A process in another zone reads every value shifted by the difference: a row a process in `Europe/Warsaw` writes for `2026-09-30T22:00:00Z` holds `2026-10-01 00:00:00.000`, which a UTC process reads as `2026-10-01T00:00:00Z`.
- In a UTC session, SQL that computes dates works in UTC: a month that starts at local midnight starts the day before, and a legacy schema that stores local wall-clock datetimes reads them shifted by the zone offset. Such a schema sets `TimeZone: 'SYSTEM'`.
- A named zone such as `Europe/Warsaw` is refused with `OrmException` when the driver resolves: `mysql2` reads datetimes only in the process zone, in UTC or at a fixed offset. A fixed offset does not follow daylight saving time.
- `pinSessionZone()` runs the `SET time_zone` on every new pooled connection and `openDedicatedConnection()` on each dedicated one. `acquire()` hands out a pooled connection only after that `SET` succeeded.
- `MySqlDatetimeValueConverter` extends `SqlDatetimeValueConverter` (from `@spinajs/orm-sql`): it writes an instant as the session wall clock with milliseconds, `yyyy-MM-dd HH:mm:ss.SSS`, which `DATETIME(3)` and `TIMESTAMP(3)` columns keep exactly, and reads text without an offset in the same zone. A `Date` from `mysql2` keeps its instant. For a `DATE` column it writes the calendar day: of the value in its own zone in a UTC connection, and in the connection's zone with any other `TimeZone`, because `mysql2` reads a `DATE` back as midnight there. For a numeric column (`int`, `bigint`, `decimal`, ...) it writes Unix seconds, or milliseconds under `@DateTime({ unit: 'milliseconds' })`. Text that is not a datetime, such as the `DECIMAL` value `mysql2` returns as a string, is read as a number in the same unit. See [Value converters and defaults](../orm-sql/05-value-converters-and-defaults.md).
- `driver.clock().now()` returns the session clock, the clock datetimes are written in, so a `where('At', '<=', driver.clock().now())` compares like with like in every mode. `driver.clock().ago(amount, unit)` counts back from the same clock: `(UTC_TIMESTAMP(3) - INTERVAL …)` in UTC (the default), or `(NOW(3) - INTERVAL …)` with `SYSTEM` or an offset (`MySqlClockQueryCompiler` / `MySqlSessionClockQueryCompiler`). `driver.clock().epochMillis()` reads `UTC_TIMESTAMP` in every mode: an epoch is an instant, not a wall clock.

### Value types

What `mysql2` returns with the driver's settings:

| Column | Value | Note |
| --- | --- | --- |
| `BIGINT` | `number` | Above 2^53 - 1 (`Number.MAX_SAFE_INTEGER`) the value is rounded without an error. |
| `DECIMAL`, `NUMERIC` | `string` | `SUM()` and `AVG()` of exact columns are strings too. |
| `DATETIME`, `TIMESTAMP` | `Date` | `MySqlDatetimeValueConverter.fromDB()` turns it into a UTC `DateTime` on a model with a datetime converter. |
| `TIME` | `string` | |
| `JSON` | parsed value | `Options.jsonStrings: true` returns the text. |
| `BOOLEAN` | `0` or `1` | It is a `TINYINT(1)`; mark the property `@Bool()`. |

For ids or counters above 2^53 - 1 set `Options: { supportBigNumbers: true }`: values `mysql2` cannot hold exactly come back as strings, the others as numbers. With `bigNumberStrings: true` added, every `BIGINT` is a string.

`MYSQL_SQL_DIALECT` (exported) describes these types to the raw SQL checks of [`@SqlDialect`](../orm-sql/07-adding-a-sql-dialect.md); both drivers carry it. A connection that changes them through `Options` (`decimalNumbers`, `supportBigNumbers`, `dateStrings`) needs a driver subclass with its own profile: `@SqlDialect({ ...MYSQL_SQL_DIALECT, families: { ...MYSQL_SQL_DIALECT.families, bigint: 'string' } })`.

### Query plans

`driver.explain(sql, bindings)` runs `EXPLAIN FORMAT=JSON` on one `SELECT` or `WITH` statement and returns a `QueryPlan` built by `normalizeMysqlPlan`. `mysql2` writes the bindings into the statement text, as for every statement, so the plan prints them as literals; the slow-query capture replaces them with `?`. The statement itself never runs (no `ANALYZE`), and the EXPLAIN uses a pool connection of its own, outside the transaction in scope. See [Plans: mysql](../orm/13-observability-and-resilience.md#plans-mysql).

## Configuration

Connection keys are listed in [Connections](../orm/01-connections.md#configuration). This table says what `MySqlOrmDriver` does with each.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | required | `orm-driver-mysql`, `orm-driver-mysql-ssh`, or your subclass's string | Selects this driver. |
| `db.Connections[].Name` | `string` | required | | Connection name; logger `orm-driver-<Name>`; `connection` label of the pool metrics. |
| `db.Connections[].Host` | `string` | `mysql2`: `localhost` | | `host` of the pool. |
| `db.Connections[].Port` | `number` | `mysql2`: `3306` | | `port` of the pool. |
| `db.Connections[].User`, `.Password` | `string` | | | Credentials. `Password` is not put on `OrmException` or the `Orm` log. |
| `db.Connections[].Database` | `string` | | | `database` of the pool; default schema of `schema().tableInfo()`. |
| `db.Connections[].Pool.Max` | `number` | `10` | `>= 1` | `connectionLimit`. |
| `db.Connections[].Pool.Min` | `number` | `0` | `>= 0` | `maxIdle` when above `0`; with `0`, `maxIdle` is `Pool.Max`. Connections are not pre-opened. |
| `db.Connections[].Pool.IdleTimeout` | `number` | `30000` | ms | `idleTimeout`. |
| `db.Connections[].Pool.AcquireTimeout` | `number` | `10000` | ms | **Not applied.** The pool queues without limit (`waitForConnections: true`, `queueLimit: 0`). |
| `db.Connections[].Resilience.*` | `IConnectionResilienceOptions` | `30000`, `5`, `200`, `5000` | | Health probe interval and retry policy. |
| `db.Connections[].Encoding` | `string` | unset: on a utf8mb4 database every new connection takes the database's default collation (`collation_database`, eg. `utf8mb4_0900_ai_ci` on a default MySQL 8); on any other database the session stays `mysql2`'s `utf8mb4_unicode_ci` | a `mysql2` charset or collation name, eg. `utf8mb4`, `UTF8MB4_GENERAL_CI` | `charset` of the pool; with it (or a `charset` in `Options`) the session collation is left as the charset sets it. An unknown name (eg. `utf-8`) makes `connect()` reject with `Unknown charset`. A session collation other than the columns' makes a compare of `CAST(… AS CHAR)` or `Wrapper.Text()` with a column fail with `Illegal mix of collations`. The session follows the database named in `Database`, not a later `USE`, and columns with their own `COLLATE` can still clash. |
| `db.Connections[].TimeZone` | `string` | `UTC` | `UTC` (`Z`, `+00:00`), `SYSTEM`, an offset `±HH:MM` | Session zone, `mysql2` `timezone`, datetime text and `driver.clock().now()`. See [Dates and time zone](#dates-and-time-zone). Anything else fails the resolve with `OrmException`. |
| `db.Connections[].Options` | `object` | | `mysql2` pool options | Passed to `mysql2` as is: `ssl`, `serverPublicKey`, `allowPublicKeyRetrieval` ([Login without TLS](#login-without-tls)), `connectTimeout`, `decimalNumbers` and so on. The keys above that have their own setting win over the same key here, and `timezone` always comes from `TimeZone`. `mysql2` logs `Ignoring invalid configuration option` for a key it does not know. |
| `db.Connections[].AliasSeparator` | `string` | `$` | | Wraps generated table aliases. |
| `db.Connections[].Migration.*` | | | | See [Migrations](../orm/10-migrations.md) and [DDL is not transactional](06-schema-views-and-events.md#ddl-is-not-transactional). |

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode } from '@spinajs/orm';
import _ from 'lodash';

export class ShopConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'shop',
        Connections: [
          {
            Name: 'shop',
            Driver: 'orm-driver-mysql',
            Host: process.env.DB_HOST ?? '127.0.0.1',
            Port: Number(process.env.DB_PORT ?? 3306),
            User: process.env.DB_USER ?? 'shop',
            Password: process.env.DB_PASSWORD ?? '',
            Database: 'shop',
            Pool: { Min: 2, Max: 20, IdleTimeout: 30000 },
            Resilience: { HealthCheckInterval: 30000, MaxRetries: 5, RetryDelay: 200, MaxRetryDelay: 5000 },
            Migration: {
              Table: 'spinajs_migration',
              Transaction: { Mode: MigrationTransactionMode.PerMigration },
            },
          },
        ],
      },
    });
  }
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| MySQL driver | `'orm-driver-mysql'` and `MySqlOrmDriver`; `@NewInstance()`, one instance per connection entry, resolved by `Orm` at boot from `Driver` | `MySqlOrmDriver` | `MySqlSSHOrmDriver` (`'orm-driver-mysql-ssh'`, see [SSH tunnel](02-ssh-tunnel.md)) | Subclass with `@Injectable('<string>') @NewInstance()`. Use a new string for chosen connections, or `'orm-driver-mysql'` to replace it everywhere. Register before `Orm` resolves. |
| Connection setup | `poolConfig()` (protected), `connect()` (public) | `poolConfig()` maps the keys above; `connect()` opens and proves the pool | | Override `poolConfig()` to compute `mysql2` options that configuration cannot hold, eg. a CA read from a file; spread `super.poolConfig()` to keep the `timezone` of `TimeZone`. Both connect paths use it, `MySqlSSHOrmDriver` included. Override `connect()` only to change how the pool is opened; call `Lifecycle.setState(ConnectionState.Connected)` when the link is proven. |
| Session collation | `pinSessionCollation(pool, config)` (protected) | `SET collation_connection = IF(@@character_set_database = 'utf8mb4', @@collation_database, @@collation_connection)` per new connection when `config` has no `charset`; a failure is logged as a warning and the connection keeps `mysql2`'s collation | | `openPool()` calls it with the config it opens; `openDedicatedConnection()` sends the same statement when `dedicatedConnectionOptions()` has no `charset`. |
| Session zone | `pinSessionZone(pool)`, `acquire(done, pool?)` (protected) | `SET time_zone` per new connection unless `TimeZone` is `SYSTEM`; `acquire()` waits for it and destroys a connection on which it failed | | `openPool()` calls both. A pool built without `pinSessionZone()` hands out connections in the server's zone, whatever `TimeZone` says. |
| Auto-increment step | `trackAutoIncrementStep(pool)` (protected) | one `SET` per new connection that turns on the session tracker for `auto_increment_increment`; a failure leaves the step unknown and the connection usable | | `openPool()` calls it. A pool built without it reports no keys for multi-row inserts. See [The step of a connection](04-inserts-and-generated-keys.md#the-step-of-a-connection). |
| Error mapping | `mapMySqlError(err, driver, query, bindings)` (exported function) | the table in [Errors](#errors) | | Not a DI service. Catch the ORM errors instead; override `executeOnDb()` only to map more `errno` values. |
| Retry policy | `isRetryableError(err)` (public engine hook) | shared codes, `fatal` errors, never inside a transaction or for a write that was sent and got no answer | | Override, call `super.isRetryableError(err)` first so the transaction guard stays. Set `Resilience.MaxRetries: 0` to turn retries off. |
| Pool gauges | `poolMetrics()` (public) | reads `mysql2`'s internal `_allConnections`, `_freeConnections`, `_connectionQueue`; zeros when they are absent | | Override when you swap the pool implementation. Must never throw. |
| Health probe | `ping()` (public) | `SELECT 1` once, no retry | | Override to probe something stronger, eg. a replica's lag. Must return `false`, not throw. |
| Response schema types | `ResponseSchemaTypes` (public, readonly) | `decimal`, `newdecimal`, `numeric` as `{ type: 'string' }` | | Redeclare in a subclass. See [Table reflection](05-table-reflection.md). |

`IPoolMetrics` values come from `mysql2` internals, so a `mysql2` upgrade that renames them reports zeros instead of failing the health check.

### Connection setup: custom implementation

Override `poolConfig()` when a `mysql2` option has to be computed at runtime, eg. a CA certificate read from a file whose path is in configuration. `connect()` keeps proving the pool and replacing the old one. Register the class before `Orm` resolves.

```ts sample
import { readFileSync } from 'fs';
import { Injectable, NewInstance } from '@spinajs/di';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';
import { PoolOptions } from 'mysql2';

/**
 * Reads the CA certificate from `Options.CaFile`; everything else in `Options` reaches mysql2 as is.
 */
@Injectable('orm-driver-mysql-tls')
@NewInstance()
export class TlsMySqlOrmDriver extends MySqlOrmDriver {
  protected poolConfig(): PoolOptions {
    const { CaFile, ...config } = super.poolConfig() as PoolOptions & { CaFile: string };

    return { ...config, ssl: { ca: readFileSync(CaFile, 'utf8'), rejectUnauthorized: true } };
  }
}
```

Use it from a connection entry:

```ts
{ Name: 'billing', Driver: 'orm-driver-mysql-tls', Host: 'db.internal', User: 'billing', Password: '...', Database: 'billing', Encoding: 'UTF8MB4_GENERAL_CI', Options: { CaFile: '/etc/ssl/rds-ca.pem' } }
```

### Retry policy: custom implementation

Override `isRetryableError()` to retry more error codes. Return `true` only when the server did not apply the statement; a retried write that did apply runs twice.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';

/** After a writer failover the old writer turns read-only and rejects writes with code ER_OPTION_PREVENTS_STATEMENT. */
const FAILOVER_CODES = new Set(['ER_OPTION_PREVENTS_STATEMENT', 'ER_SERVER_SHUTDOWN']);

@Injectable('orm-driver-mysql')
@NewInstance()
export class FailoverAwareMySqlDriver extends MySqlOrmDriver {
  public isRetryableError(err: unknown): boolean {
    if (super.isRetryableError(err)) {
      return true;
    }

    // super() already said no inside a transaction; keep that answer
    if (this.Transactions.Current) {
      return false;
    }

    let current: any = err;
    for (let depth = 0; current && depth < 5; depth++) {
      if (FAILOVER_CODES.has(current.code)) {
        return true;
      }
      current = current.inner ?? current.cause;
    }

    return false;
  }
}
```

Registered under `'orm-driver-mysql'`, it replaces the stock driver for every connection that names that string. Import the module before `Orm` resolves.

## Migration lock

The driver registers `MySqlMigrationLock` as the migration run lock ([Locking](../orm/31-running-migrations.md#locking)). `mySqlLockName(key)` (exported) returns the `GET_LOCK` name it takes for a lock key.

1. It takes `GET_LOCK('spinajs_mig_<sha1 of the lock key>', 0)`, polled, on a connection of its own from `openDedicatedConnection()`, outside the pool, with the connection attribute `program_name` set to `spinajs-migration-lock:<Name>` and `wait_timeout` raised to 2147483 s (about 24 days, the largest value every platform accepts), so a long migration does not idle it out. While held it is queried every `min(StaleAfter / 3, 30 s)`. GET_LOCK names are server-wide and limited to 64 characters, so the key, which names the database, is hashed. `MySqlSSHOrmDriver` opens that connection through an SSH tunnel of its own (`dedicatedConnectionOptions()`), which a reconnect of the pool leaves open.
2. It writes no lock-table row. A process that takes only the row, such as one with `Migration.Lock.Mode: 'table'`, is not kept out: use one mode for all processes.
3. Before each migration it checks `IS_USED_LOCK(name) = CONNECTION_ID()` on that connection. If the connection was killed, the run stops with `MigrationLockLostException`.
4. `release()` runs `RELEASE_LOCK(name)` and ends the connection.
5. With `Migration.Lock.Mode: 'table'`, mysql2's `FOUND_ROWS` flag does not matter to the lock. The row's refresh reads 0 affected rows as "another run took the row", but it always writes a new `AcquiredAt`, so it reports 1 with or without the flag.
6. `GET_LOCK` is local to one server. On a multi-primary cluster (Galera / Percona XtraDB Cluster, Group Replication in multi-primary mode) it does not keep out a run on another node, and nothing else does: set `Migration.Lock.Mode: 'table'` there.

To see a holder: `SELECT IS_USED_LOCK('spinajs_mig_…')` returns the connection id, which `SHOW PROCESSLIST` lists. `SELECT PROCESSLIST_ID, ATTR_VALUE FROM performance_schema.session_connect_attrs WHERE ATTR_NAME = 'program_name' AND ATTR_VALUE LIKE 'spinajs-migration-lock:%'` lists every lock connection.

## Important behaviour

- Importing the package registers both drivers. `DI.register(MySqlOrmDriver).as('orm-driver-mysql')` repeats what the decorator did; it is harmless.
- `Pool.AcquireTimeout` is not applied: `mysql2` has no acquire timeout, and the pool queues without limit. Without `Options.ssl` there is no TLS.
- By default (no `TimeZone`, or `UTC`) every new connection is pinned to UTC; with an offset it is pinned to that offset. A connection on which that `SET` fails is destroyed and the statement or transaction that took it fails. With `TimeZone: 'SYSTEM'` the driver sends no `SET time_zone` and reads and writes datetimes in the node process zone, so the process and the server must run in the same zone.
- `decimalNumbers` stays off unless `Options` turns it on: `DECIMAL` and `NUMERIC` values come back as strings, so precision above 2^53 survives. `ResponseSchemaTypes` documents them as `string` for the generated response schema; a connection with `Options.decimalNumbers: true` needs a driver that redeclares it ([example](05-table-reflection.md#response-schema-types-custom-implementation)).
- A reconnect by `Lifecycle.withReconnect()` or the health probe ends the replaced pool once every connection it lent out is back (checked every second), so a transaction still running on it keeps its connection.
- A failed `connect()` ends only the pool it just created; `this.Pool` stays the previous pool, so the next retry attempt fails with that pool's transport error and `Lifecycle.withReconnect()` keeps retrying.
- `connect()` sets `Connected` itself, because it proves the link with a real connection.
- `ping()` bypasses `Lifecycle.withReconnect()`, so a dead server does not turn every probe into a reconnect loop.
- `OrmException` from a failed statement carries the bindings (`params`). Log it with care when bindings hold personal data.
- Size `Pool.Max` against the server's `max_connections`: each process and each connection entry opens its own pool.
- The server's `sql_mode` must not contain `NO_BACKSLASH_ESCAPES`: `mysql2` escapes every bound value with backslashes. `connect()` reads the mode and rejects with an `OrmException` when it is set. The mode is read when a pool opens, not on each connection the pool adds later: do not turn it on while an application runs. See [Literal quoting](07-set-membership-and-literals.md#configuration).
- `openDedicatedConnection(programName?)` (public) opens a `mysql2/promise` connection outside the pool with the same settings, session zone and collation; `programName` becomes its `program_name` connection attribute. The caller ends it. Use it for a lock or a session that must outlive one statement.
- `UniqueViolation` extends `ResourceDuplicated` from `@spinajs/exceptions`, not `OrmException`: a `catch` that tests `instanceof OrmException` does not see duplicates. See [Errors](#errors).
- The constraint names come from the server's message text. A server running with a non-English `lc_messages` reports the right class but leaves `constraint`, `table` and `columns` empty.

## Best practices

- Put only `mysql2` pool options in `Options`; it reaches `mysql2` unfiltered.
- Leave `Options.multipleStatements` off: with it, one injected fragment of raw SQL can carry a second statement.
- When you subclass the driver, call `super.resolve()` first in `resolve()` and keep `@NewInstance()`: each connection needs its own driver and container.
- Put credentials in environment variables and read them in the configuration class, as in the sample above.
- Watch `orm_pool_waiting` and `orm_pool_acquire_seconds`: with an unbounded queue, a saturated pool shows up as latency, not as errors.

## Patterns and antipatterns

```ts
// Don't: 'utf-8' is not a MySQL charset name; connect() rejects with Unknown charset
{ Name: 'billing', Driver: 'orm-driver-mysql', Encoding: 'utf-8', Options: { ssl: { ca: '...' } } }

// Do
{ Name: 'billing', Driver: 'orm-driver-mysql', Encoding: 'utf8mb4', Options: { ssl: { ca: '...' } } }
```

```ts
// Don't: a subclass without its own registration string; no connection can select it
export class AuditedMySqlDriver extends MySqlOrmDriver {}

// Do
@Injectable('orm-driver-mysql-audited')
@NewInstance()
export class AuditedMySqlDriver extends MySqlOrmDriver {}
```

## Examples

### Boot the ORM on MySQL

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import '@spinajs/orm-mysql';

export async function bootstrap(): Promise<Orm> {
  // importing @spinajs/orm-mysql registered 'orm-driver-mysql' and 'orm-driver-mysql-ssh'
  // resolving fails until `npx spinajs migrate-up` has applied the shop migrations
  return await DI.resolve(Orm);
}
```

### Report the pool state of the shop connection

```ts sample
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';

export async function shopPoolReport() {
  const orm = await DI.resolve(Orm);
  const shop = orm.Connections.get('shop')!;
  const pool = shop.poolMetrics();

  return {
    healthy: shop.Lifecycle.State === ConnectionState.Connected,
    open: pool.Size,
    busy: pool.InUse,
    queued: pool.Waiting,
  };
}
```

### Reject a second account with the same email

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver, UniqueViolation } from '@spinajs/orm';

export async function registerCustomer(email: string): Promise<'created' | 'taken'> {
  const shop = DI.resolve<OrmDriver>('OrmConnection', ['shop'])!;

  try {
    await shop.insert().into('customers').values({ Email: email });
    return 'created';
  } catch (err) {
    // ER_DUP_ENTRY on the unique index customers.email_unique
    if (err instanceof UniqueViolation && err.constraint === 'email_unique') {
      return 'taken';
    }
    throw err;
  }
}
```

### Expire sessions by the database clock

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';

export async function purgeExpiredSessions(): Promise<void> {
  const shop = DI.resolve<OrmDriver>('OrmConnection', ['shop'])!;

  // DELETE FROM `sessions` WHERE `ExpiresAt` < UTC_TIMESTAMP(3)
  await shop.del().from('sessions').where('ExpiresAt', '<', shop.clock().now());
}
```

### Run a raw report query on the shop connection

```ts sample
import { DI } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';

export async function unpaidOrderCount(): Promise<number> {
  const shop = DI.resolve<OrmDriver>('OrmConnection', ['shop'])!;
  const rows = (await shop.select().from('orders').where('Paid', false).count('Id', 'Total')) as unknown as Array<{ Total: number }>;

  return rows[0].Total;
}
```

## Related

- [SSH tunnel](02-ssh-tunnel.md): the `MySqlSSHOrmDriver` variant.
- [Transactions](03-transactions.md): how statements find the transaction's connection.
- [Extending the driver](08-customizing-the-dialect.md): every class the driver registers and how to swap one.
- [`SqlDriver`](../orm-sql/01-sql-driver.md): the base class, `execute()` and the driver contract.
- [Connections](../orm/01-connections.md): `db.Connections`, `Orm.Connections`, `@Connection`.
- [Observability and resilience](../orm/13-observability-and-resilience.md): health probe, retry loop, pool metrics.
