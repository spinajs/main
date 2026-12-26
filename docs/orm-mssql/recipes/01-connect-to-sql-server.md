# Connect to SQL Server

Point a `db.Connections` entry at `orm-driver-mssql` and every model, query and migration of `@spinajs/orm` runs on Microsoft SQL Server. This recipe sets up a production connection: credentials from the environment, a validated TLS certificate, a sized pool, a fixed schema and atomic migrations. It then checks that the connection is up.

## When to use

- A new application stores its data in Microsoft SQL Server.
- You move an existing connection to SQL Server, or tune one (TLS, pool, timeouts, named instance).

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-mssql`, `@spinajs/log`, `@spinajs/configuration`, `@spinajs/di`
- A database and a SQL login that may create tables in it (migrations run as this login).
- Optional: the CA certificate that signed the server's certificate, when it is not a public CA.

## Steps

1. Install the driver next to the ORM:

```sh
npm install @spinajs/orm @spinajs/orm-mssql @spinajs/log
```

2. Add the connection in your configuration class. Read the host, the login and the CA file path from environment variables; never put them in the file.

```ts sample
import { readFileSync } from 'fs';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { MigrationTransactionMode } from '@spinajs/orm';
import _ from 'lodash';

export class ShopDatabaseConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    const caFile = process.env.DB_CA_FILE;

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'shop',
        Connections: [
          {
            Name: 'shop',
            Driver: 'orm-driver-mssql',
            Host: process.env.DB_HOST ?? '127.0.0.1',
            Port: Number(process.env.DB_PORT ?? 1433),
            User: process.env.DB_USER ?? 'shop',
            Password: process.env.DB_PASSWORD ?? '',
            Database: 'shop',
            Pool: { Min: 2, Max: 20, IdleTimeout: 30000, AcquireTimeout: 10000 },
            Resilience: { HealthCheckInterval: 15000 },
            Migration: { Transaction: { Mode: MigrationTransactionMode.PerMigration } },
            Options: {
              Schema: 'dbo',
              TrustServerCertificate: false,
              ...(caFile ? { CryptoCredentialsDetails: { ca: readFileSync(caFile, 'utf8') } } : {}),
              ConnectionTimeout: 5000,
              RequestTimeout: 30000,
            },
          },
        ],
      },
    });
  }
}
```

3. Import `@spinajs/orm-mssql` once, before the ORM resolves. The import registers `MsSqlOrmDriver` in the container under `orm-driver-mssql`. Import `@spinajs/log` as well: `Orm` needs a registered logger to boot.
4. Apply the migrations with `npx spinajs migrate-up`. `Orm` refuses to start while migrations are pending.
5. Resolve `Orm` and check the connection. `ping()` runs `SELECT 1` and answers `false` instead of throwing.

```ts sample
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';
import '@spinajs/log';
import '@spinajs/orm-mssql';

export async function shopDatabaseStatus() {
  const orm = await DI.resolve(Orm);
  const shop = orm.Connections.get('shop')!;

  return {
    connected: shop.Lifecycle.State === ConnectionState.Connected,
    reachable: await shop.ping(),
  };
}
```

From here on, models with `@Connection('shop')` (or no `@Connection`, since `shop` is the default) read and write through this pool. Their tables are named `[shop].[dbo].[<table>]`.

## How it works

`connect()` opens one `mssql.ConnectionPool` per connection entry from `connectionConfig()`, connects it, and runs `USE [shop]`. A failure closes the pool and fails the boot with `OrmException('Failed to connect to database for connection shop ...')`.

| Connection key | `mssql` option |
| --- | --- |
| `Host`, `Port`, `User`, `Password`, `Database` | `server`, `port`, `user`, `password`, `database` |
| `Options.TrustServerCertificate` (default `false`) | `options.trustServerCertificate` |
| `Options.CryptoCredentialsDetails` (default `{}`) | `options.cryptoCredentialsDetails` |
| `Options.Encrypt` (unset: the `mssql` default, `true`) | `options.encrypt` |
| `Options.InstanceName` | `options.instanceName`; the port is then looked up through SQL Server Browser |
| `Options.ConnectionTimeout`, `Options.RequestTimeout` (unset: 15000 ms each) | `connectionTimeout`, `requestTimeout` |
| `Pool.Min`, `Pool.Max`, `Pool.IdleTimeout`, `Pool.AcquireTimeout` (`0`, `10`, `30000`, `10000`) | `pool.min`, `pool.max`, `pool.idleTimeoutMillis`, `pool.acquireTimeoutMillis` |
| none, always set | `options.useUTC: true` |

- `Options.Schema` is not sent to `mssql`. The driver writes it into every table name, so queries do not depend on the login's default schema.
- `Migration.Transaction.Mode: PerMigration` wraps each migration in a transaction. SQL Server rolls back `CREATE TABLE` and `ALTER TABLE` with it, so a failed migration leaves no half-built table.
- Migration runs are locked with `sp_getapplock` on a pool of one connection, so two deploys never migrate the same database at once. See [Migration lock](../01-configuration.md#migration-lock).
- `Orm` runs `ping()` every `Resilience.HealthCheckInterval` and marks the connection `Degraded` when it fails.

The full key list is in [Connection](../01-configuration.md#configuration); the health probe in [Observability and resilience](../../orm/13-observability-and-resilience.md).

## Variations

- **A named instance.** Set `Options: { InstanceName: 'SQLEXPRESS' }` and leave out `Port`. `mssql` asks SQL Server Browser (UDP 1434) for the port.
- **Two databases on one server.** Add a second entry with its own `Name` and `Database`; each entry opens its own pool. See [Connect to two databases](../01-configuration.md#connect-to-two-databases-on-a-custom-port).
- **An `mssql` option the driver does not pass**, such as Windows (NTLM) authentication or an application name. Subclass `MsSqlOrmDriver`, override `connectionConfig()`, spread `super.connectionConfig()`, and register the subclass under its own driver string. See [Connection setup: custom implementation](../01-configuration.md#connection-setup-custom-implementation).
- **Retries after a dropped connection.** The driver does not retry statements. Wrap `executeOnDb()` in `this.Lifecycle.withReconnect()` in a subclass, as in [Retry statements after a dropped connection](../02-executing-statements.md#retry-statements-after-a-dropped-connection).
- **Local development against a container.** Set `TrustServerCertificate: true` there; the container's certificate is self-signed.

## Pitfalls

- **A self-signed certificate is refused.** `TrustServerCertificate` defaults to `false`, so the boot fails on a certificate Node does not trust. Pass the CA in `CryptoCredentialsDetails`; `true` accepts any certificate and belongs only in local development.
- **Option keys are PascalCase.** `Options.TrustServerCertificate` is read; `Options.trustServerCertificate` is ignored without an error. Any other `mssql` option under `Options` is ignored too.
- **No statement retries.** A dropped connection fails the statement that was running on it.
- **`poolMetrics()` reports an empty pool.** The driver does not override it, so `Size`, `InUse` and `Waiting` are `0` and the `orm_pool_*` metrics of this connection stay flat. A saturated pool shows up as statements that wait up to `Pool.AcquireTimeout` and then fail.
- **`connect()` twice leaks a pool.** A second `connect()` without `disconnect()` opens a new pool and leaves the old one open. A failed health probe calls `connect()` again.
- **Too many connections.** Every process and every connection entry opens its own pool. Keep `Pool.Max` times the number of processes below what the server allows.

## See also

- [Connection](../01-configuration.md)
- [Connections](../../orm/01-connections.md): every `db.Connections` key and `@Connection`
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- [Write migrations for SQL Server](03-write-migrations-for-sql-server.md)
- [Get generated keys and upsert with MERGE](02-generated-keys-and-merge-upserts.md)
