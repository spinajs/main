# Connection

`MsSqlOrmDriver` is the connection class for SQL Server. A `db.Connections` entry with `Driver: 'orm-driver-mssql'` gets one driver instance, which opens a connection pool from the `mssql` package and answers every query on that connection.

## How it works

1. **Registration.** Importing `@spinajs/orm-mssql` runs `@Injectable('orm-driver-mssql')` and `@NewInstance()` on `MsSqlOrmDriver`: the class is registered in the root container under the string `orm-driver-mssql`, one new instance per resolve. `DI.register(MsSqlOrmDriver).as('orm-driver-mssql')` makes the same registration explicitly.
2. **Resolve.** `Orm.createConnections()` reads `db.Connections` and resolves each entry's `Driver` string with the entry as the constructor argument. A string with no registration throws `OrmException('ORM connection driver <Driver> not registered')`.
3. **Constructor.** `MsSqlOrmDriver` merges `{ AliasSeparator: '#' }` under the entry, so a configured `AliasSeparator` still wins. `OrmDriver` then merges the result over its defaults.
4. **`resolve()`.** `OrmDriver.resolve()` creates the `orm-driver-<Name>` logger and the driver's child container `this.Container`. `SqlDriver.resolve()` registers the shared SQL classes. `MsSqlOrmDriver.resolve()` registers the T-SQL classes listed in [Extending the driver](08-extending-the-driver.md#what-the-driver-registers).
5. **`connect()`.** Throws when the entry has no `Database`. Opens a new `mssql.ConnectionPool` for this connection with the object `connectionConfig()` builds: `Host`, `Port`, `User`, `Password`, `Database`, the TLS and timeout options, `useUTC: true` and the pool settings. It connects the pool, which logs in to that database. On failure it closes that pool, keeps the one the driver already had and re-throws; `Orm` wraps the error in `OrmException('Failed to connect to database for connection <Name> ...')`.
6. **Health check.** `Orm` starts the health check, which calls `ping()`. `ping()` runs `SELECT 1` and returns `true`, or `false` on any error.
7. **`disconnect()`.** Stops the health check, sets the state to `Disconnected`, closes the pool and clears it.

A connection without a pool (before the first successful `connect()` or after `disconnect()`) rejects every statement and `transaction()` with an `OrmException` that names the connection, `ENOTOPEN` on `err.inner.code`; `ping()` answers `false`.

```mermaid
sequenceDiagram
  participant Orm
  participant D as MsSqlOrmDriver
  participant M as mssql
  Orm->>D: resolve 'orm-driver-mssql' with the connection entry
  D->>D: resolve(): child container, SQL and T-SQL registrations
  Orm->>D: connect()
  D->>M: new ConnectionPool({ server, port, user, password, database, options, pool }).connect()
  Orm->>D: ping() every HealthCheckInterval
  D->>M: SELECT 1
```

## Configuration

Keys of one `db.Connections[]` entry. Keys this driver does not read are listed as ignored, so a value you set there has no effect.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | none | `'orm-driver-mssql'`, or the string of a subclass | Selects `MsSqlOrmDriver`. |
| `db.Connections[].Name` | `string` | `'orm-driver'` | any | Connection name for `@Connection('...')` and `Orm.Connections.get()`; also names the logger `orm-driver-<Name>`. |
| `db.Connections[].Host` | `string` | none | host name or IP | Passed as `server`. |
| `db.Connections[].Port` | `number` | `1433` (the `mssql` default) | | Passed as `port`. Ignored when `Options.InstanceName` is set. |
| `db.Connections[].User` | `string` | none | | SQL login. |
| `db.Connections[].Password` | `string` | none | | SQL login password. |
| `db.Connections[].Database` | `string` | none, required | | Database the pool logs in to. Without it `connect()` throws an error that names the key. |
| `db.Connections[].AliasSeparator` | `string` | `'#'` | any | Wraps generated table aliases: `[#users#]`. `$` is the framework default; this driver replaces it. |
| `db.Connections[].Options.Schema` | `string` | none | schema name | Adds the schema to every table name: `[dbo].[users]`. Without it, a table name qualified with a database (every model query) uses `dbo`: `[shop].[dbo].[users]`. Migrations, and the read-only status the boot guard reads, refuse to run while the migration table sits only in another schema (a history written before the option was set): move it and its `_lock` table first (`ALTER SCHEMA [app] TRANSFER [dbo].[spinajs_migration]`) or remove the option. |
| `db.Connections[].Options.TrustServerCertificate` | `boolean` | `false` | `true`, `false` | Passed as `options.trustServerCertificate`. `true` accepts any server certificate, a self-signed one included. |
| `db.Connections[].Options.CryptoCredentialsDetails` | `object` | `{}` | Node TLS secure-context options | Passed as `options.cryptoCredentialsDetails`, for example a CA bundle. |
| `db.Connections[].Options.Encrypt` | `boolean` | `true` (the `mssql` default) | `true`, `false` | Passed as `options.encrypt`. |
| `db.Connections[].Options.InstanceName` | `string` | none | named instance | Passed as `options.instanceName`; `mssql` then looks the port up through SQL Server Browser. |
| `db.Connections[].Options.RequestTimeout` | `number` | `15000` (the `mssql` default) | ms | Passed as `requestTimeout`. |
| `db.Connections[].Options.ConnectionTimeout` | `number` | `15000` (the `mssql` default) | ms | Passed as `connectionTimeout`. |
| `db.Connections[].Pool.Min` | `number` | `0` | | Passed as `pool.min`. |
| `db.Connections[].Pool.Max` | `number` | `10` | | Passed as `pool.max`. |
| `db.Connections[].Pool.IdleTimeout` | `number` | `30000` | ms | Passed as `pool.idleTimeoutMillis`. |
| `db.Connections[].Pool.AcquireTimeout` | `number` | `10000` | ms | Passed as `pool.acquireTimeoutMillis`. |
| `db.Connections[].Resilience.HealthCheckInterval` | `number` | see [Connections](../orm/01-connections.md) | ms | How often `ping()` runs. |
| `db.Connections[].Migration.*` | | see [Migrations](../orm/10-migrations.md) | | `Check`, `Table`, `Transaction.Mode`, `Lock`. |
| any other `Options.*` key | | ignored | | Other `mssql` options are **not** passed through. |

`mssql` fills what is not configured with its own defaults: `encrypt: true`, port `1433`, a 15 000 ms connect timeout and a 15 000 ms request timeout. For any other `mssql` option, override `connectionConfig()` (see [the custom implementation below](#connection-setup-custom-implementation)).

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode } from '@spinajs/orm';
import _ from 'lodash';

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'mssql',
        Connections: [
          {
            Name: 'mssql',
            Driver: 'orm-driver-mssql',
            Host: 'sql.internal',
            User: 'app',
            Password: 'Str0ng!Passw0rd',
            Database: 'shop',
            Pool: { Min: 2, Max: 20, IdleTimeout: 30000, AcquireTimeout: 10000 },
            Resilience: { HealthCheckInterval: 30000 },
            Migration: {
              Transaction: { Mode: MigrationTransactionMode.PerMigration },
            },
            Options: {
              Schema: 'dbo',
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
| The driver | `'orm-driver-mssql'` in the root container, new instance per connection (`@Injectable`, `@NewInstance`) | `MsSqlOrmDriver` | none shipped | Subclass `MsSqlOrmDriver` with its own `@Injectable('<string>')`, and set that string as `Driver`. Or `DI.register(MySubclass).as('orm-driver-mssql')` before `Orm` resolves, to use it for every MSSQL connection. |
| Connection setup | `MsSqlOrmDriver.connect()`, `disconnect()`, `ping()`; `connectionConfig()` (protected) builds the `mssql.config` | one `mssql.ConnectionPool` per connection | | Override `connectionConfig()` to pass more `mssql` options; spread `super.connectionConfig()` so `useUTC` and the configured options stay. Override `connect()` only to change how the pool is opened, and assign the pool to `this._connectionPool`; `executeOnDb()`, transactions and `disconnect()` read it from there. Call `Lifecycle.setState(ConnectionState.Connected)` when the pool is open. |
| Connection of its own | `MsSqlOrmDriver.openDedicatedPool(appName?)` (public); `dedicatedPoolConfig(appName?)` (protected) builds its `mssql.config` | a pool of exactly one connection outside the driver's pool; the caller closes it | | Call it for work that must stay on one session, such as `sp_getapplock` with a session owner. Override `dedicatedPoolConfig()` to change its options. |
| Migration lock | `MigrationLock`, new instance | `MsSqlMigrationLock` (exported) | the lock table alone, on engines without a server lock | Extend `MsSqlMigrationLock`, register `.as(MigrationLock)`; see [Migration lock](#migration-lock). |
| Migration table check | `DefaultMigrationService` | `MsSqlMigrationService` (exported): refuses to run while the migration table sits only outside `Options.Schema` | | Extend `MsSqlMigrationService`, register `.as(DefaultMigrationService)`. |
| Dialect profile | `MSSQL_SQL_DIALECT` (exported), attached with `@SqlDialect()` | the SQL grammar and the JavaScript type of each column family | | Pass a changed copy to `@SqlDialect()` on a driver subclass when it reads values differently; see [Adding a SQL dialect](../orm-sql/07-adding-a-sql-dialect.md). |
| Table reflection | `CatalogReader`, resolved with `[driver]` by `schema().tableInfo(name, schema?)` | `MsSqlCatalogReader`: `INFORMATION_SCHEMA` queries | | Subclass it and override `tableInfo()` to fix the column descriptors, then register it `.as(CatalogReader)` in a driver subclass's `resolve()`; see [Important behaviour](#important-behaviour) and [Extending the driver](08-extending-the-driver.md). |

### Connection setup: custom implementation

Override `connectionConfig()` when you need an `mssql` option the driver does not pass, such as Windows (NTLM) authentication or an application name. Spread `super.connectionConfig()` so `useUTC` and the configured options stay. Register the subclass under its own driver string; it inherits every T-SQL registration from `MsSqlOrmDriver.resolve()`.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { MsSqlOrmDriver } from '@spinajs/orm-mssql';
import mssql from 'mssql';

/** Signs in with a Windows domain account and names the application in the server's session list. */
@Injectable('orm-driver-mssql-ntlm')
@NewInstance()
export class NtlmMsSqlDriver extends MsSqlOrmDriver {
  protected connectionConfig(): mssql.config {
    const config = super.connectionConfig();

    return {
      ...config,
      domain: this.Options.Options?.Domain as string | undefined,
      options: { ...config.options, appName: 'shop-api' },
    };
  }
}
```

Then set `Driver: 'orm-driver-mssql-ntlm'` and `Options: { Domain: 'CORP' }` on the connection.

## Migration lock

The driver registers `MsSqlMigrationLock` as the migration run lock ([Locking](../orm/31-running-migrations.md#locking)).

1. It runs `sp_getapplock` with `@LockMode = 'Exclusive'`, `@LockOwner = 'Session'` and `@LockTimeout = 0`, polled. `msSqlLockResource(key)` gives the resource: the key itself up to 255 characters, `spinajs_migration:<sha256>` above. It runs on a pool of exactly one connection from `openDedicatedPool()`, so the session that owns the lock is the one every check runs on. The connection's application name is `spinajs-migration-lock:<Name>` (`program_name` in `sys.dm_exec_sessions`). SQL Server ends no idle session; to keep a proxy or gateway in front of it from doing so, the lock session is queried every `min(StaleAfter / 3, 30 s)` while held.
2. It writes no lock-table row. A process that takes only the row, such as one with `Migration.Lock.Mode: 'table'`, is not kept out: use one mode for all processes.
3. Before each migration it checks `APPLOCK_MODE('public', resource, 'Session')` on that pool. If the session was killed, the pool's new connection holds nothing and the run stops with `MigrationLockLostException`.
4. `release()` runs `sp_releaseapplock` and closes the pool. `status()` asks `APPLOCK_TEST` on the driver's pool.

To see a holder (needs `VIEW SERVER STATE`):

```sql
SELECT l.request_session_id, s.program_name, l.resource_description
FROM sys.dm_tran_locks l JOIN sys.dm_exec_sessions s ON s.session_id = l.request_session_id
WHERE l.resource_type = 'APPLICATION';
```

## Important behaviour

- **One pool per connection.** `connect()` opens a new `ConnectionPool`, and `disconnect()` closes only that connection's pool. Calling `connect()` again, as the health check does after a failed `ping()`, replaces the pool once the new one is open; the previous pool closes when the statements and transactions running on it are done.
- **No pool metrics.** The driver does not override `poolMetrics()`, so the pool gauges stay at zero.
- **`Options.InstanceName` wins over `Port`.** With an instance name, `mssql` drops the port and asks SQL Server Browser for it.
- **The server certificate is validated.** `TrustServerCertificate` defaults to `false`, as in `mssql`: `connect()` fails on a self-signed certificate, on one of a CA Node does not know and on one for another host name. Pass a private CA in `Options.CryptoCredentialsDetails`; set `TrustServerCertificate: true` only for a local server.
- **`useUTC` is always `true`.** `connectionConfig()` sets it, so `mssql` binds a `Date` as UTC and reads `DATETIME` / `DATETIME2` columns as UTC. No connection option turns it off; override `connectionConfig()` in a subclass to change it.
- **The option keys are PascalCase.** `Options.TrustServerCertificate` is read; `Options.trustServerCertificate` is not.
- **No statement retries.** `executeOnDb()` does not use `Lifecycle.withReconnect()`. A dropped connection fails the statement; the pool opens a new connection for the next one, and the health check marks the connection state. See [Executing statements](02-executing-statements.md#retry-statements-after-a-dropped-connection).
- **`schema().tableInfo(name, schema?)` reads `INFORMATION_SCHEMA`.** `schema` is the database; the ORM passes the connection's `Database`. Without it, or with the connection's own `Database`, the connection's `INFORMATION_SCHEMA` is read (with `TABLE_CATALOG` compared to it). Another database of the server is read through its own views, `[<database>].INFORMATION_SCHEMA.COLUMNS` and so on, with the name quoted in brackets (`]` doubled); a database that does not exist reads as a missing table (`null`), and a name that contains a backtick is refused with `InvalidArgument`, because the driver strips backticks from every statement. `Options.Schema`, when set, filters `TABLE_SCHEMA`. The columns come in the order of the table. `Nullable` is `IS_NULLABLE = 'YES'`, `MaxLength` is `CHARACTER_MAXIMUM_LENGTH` (`-1` for a `(MAX)` type or a type without a length), `AutoIncrement` is the column's `IDENTITY` property, and `DefaultValue` is read from `COLUMN_DEFAULT`, the default's T-SQL text. A literal becomes the value tedious reads from a column of that type: `((0))` on an `int` is `0`, on a `bit` `false`, on a `bigint` the text `'0'`; `(N'it''s')` on a character column is `it's`; `(NULL)` is `null`. An expression (`(getdate())`, `(newid())`, `(NEXT VALUE FOR [dbo].[seq])`), and a literal on any other type (a date, a `uniqueidentifier`), becomes a `RawQuery`: a new model leaves that column unset and the insert sends `DEFAULT`, so the server evaluates it. A `NOT NULL` column that is not part of the key and has only such a default is still refused by the model before the insert (`Field <name> cannot be null`); give the model a value or make the column nullable. `Unique` is set for a column of a `UNIQUE` constraint (not for the primary key). `UniqueConstraints` names the unique indexes that hold the column, read from `sys.indexes` of the table in `Options.Schema` (in any schema without one, as the columns are read): `UNIQUE` constraints and `CREATE UNIQUE INDEX` indexes, key columns only (`INCLUDE` columns are not part of an index), but not the primary key, a filtered index or a disabled one. It is empty for a `Unique` column in none of them and unset for any other column; a model upsert picks its `MERGE` target from it (see [Upsert](04-inserts-and-upserts.md#upsert)). Without `Options.Schema` every read takes the table of that name in any schema, so a table name used in several schemas of the database (`dbo.item` and `audit.item`) mixes their columns, `UNIQUE` flags and unique indexes, and an upsert can merge on columns that are unique only in the other table, which updates every row it matches; set `Options.Schema` on a connection to such a database. It returns `null` for a table that does not exist.

## Best practices

- Outside local development, leave `Options.TrustServerCertificate` unset and, for a private CA, set `Options.CryptoCredentialsDetails: { ca: ... }`.
- Set `Options.Schema` (usually `'dbo'`) so table names do not depend on the login's default schema.

## Patterns and antipatterns

```ts
// Don't: lowercase mssql keys are never read
{ Driver: 'orm-driver-mssql', Host: 'sql', Port: 14330, Options: { trustServerCertificate: false, encrypt: false } }

// Do: the PascalCase keys the driver reads, and a subclass for anything else
{ Driver: 'orm-driver-mssql', Host: 'sql', Port: 14330, Options: { TrustServerCertificate: false, Encrypt: false } }
```

## Examples

### Connect to two databases on a custom port

Each connection gets its own pool:

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class TwoDatabasesConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'shop',
        Connections: [
          { Name: 'shop', Driver: 'orm-driver-mssql', Host: 'sql.internal', Port: 14330, User: 'app', Password: 'secret', Database: 'shop', Options: { Schema: 'dbo', RequestTimeout: 60000 } },
          { Name: 'audit', Driver: 'orm-driver-mssql', Host: 'sql.internal', Port: 14330, User: 'app', Password: 'secret', Database: 'audit', Options: { Schema: 'dbo' } },
        ],
      },
    });
  }
}
```

### Check a connection from a readiness probe

```ts sample
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

export async function databaseReady(): Promise<boolean> {
  const connection = DI.get(Orm)?.Connections.get('mssql');
  return connection ? await connection.ping() : false;
}
```

## Related

- [Connections](../orm/01-connections.md): `db.Connections`, `Pool`, `Resilience` and the `OrmDriver` contract.
- [`SqlDriver`](../orm-sql/01-sql-driver.md): what the base class does before `executeOnDb()` runs.
- [Executing statements](02-executing-statements.md): how a statement reaches the pool.
- [Extending the driver](08-extending-the-driver.md): subclassing rules shared by every override.
