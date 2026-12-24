# Connect to PostgreSQL

Point a `db.Connections` entry at `orm-driver-postgres` and every model, query and migration of `@spinajs/orm` runs on PostgreSQL. This recipe sets up a production-ready connection: credentials from the environment, a schema of its own, a sized pool, TLS and a server-side statement timeout. It then checks that the connection is up.

## When to use

- A new application stores its data in PostgreSQL.
- Your tables live in a schema other than `public`, or each tenant has a schema of its own.
- You tune an existing PostgreSQL connection: pool size, acquire timeout, TLS, timeouts.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-postgres`, `@spinajs/configuration`, `@spinajs/di`
- A database, and a role that may create tables in the schema you use (migrations run as this role).
- The schema itself: the driver sets `search_path` to it but does not create it.

## Steps

1. Install the driver next to the ORM:

```sh
npm install @spinajs/orm @spinajs/orm-postgres
```

2. Add the connection in your configuration class. Read the credentials from environment variables; never put them in the file.

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class ShopDatabaseConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'shop',
        Connections: [
          {
            Name: 'shop',
            Driver: 'orm-driver-postgres',
            Host: process.env.DB_HOST ?? '127.0.0.1',
            Port: Number(process.env.DB_PORT ?? 5432),
            User: process.env.DB_USER ?? 'shop',
            Password: process.env.DB_PASSWORD ?? '',
            Database: 'shop',
            // every pooled client runs SET search_path TO "sales"
            Options: { Schema: 'sales' },
            Pool: { Min: 2, Max: 20, IdleTimeout: 30000, AcquireTimeout: 5000 },
            Resilience: { HealthCheckInterval: 15000, MaxRetries: 5, RetryDelay: 200, MaxRetryDelay: 5000 },
          },
        ],
      },
    });
  }
}
```

3. Set TLS and session settings in the environment of the process. The driver does not pass `Options` keys such as `ssl` to `pg`; `pg` reads these variables itself when it opens a connection:

```sh
# TLS, verified against the CA list of Node.js (add one with NODE_EXTRA_CA_CERTS)
PGSSLMODE=require
# bound every statement on the server; the driver appends -c TimeZone=UTC
PGOPTIONS="-c statement_timeout=5000 -c lock_timeout=2000"
# shown in pg_stat_activity
PGAPPNAME=shop-api
```

4. Import `@spinajs/orm-postgres` once, before the ORM resolves. The import registers `orm-driver-postgres` in the container.
5. Apply the migrations with `npx spinajs migrate-up`. `Orm` refuses to start while migrations are pending.
6. Resolve `Orm` and check the connection. `ping()` runs `SELECT 1`; `poolMetrics()` reads the `pg.Pool` counters; `schemas()` returns the `search_path` the connection sets.

```ts sample
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';
import '@spinajs/orm-postgres';

export async function shopDatabaseStatus() {
  const orm = await DI.resolve(Orm);
  const shop = orm.Connections.get('shop')!;
  const pool = shop.poolMetrics();

  return {
    connected: shop.Lifecycle.State === ConnectionState.Connected,
    reachable: await shop.ping(),
    searchPath: shop.schemas(),
    openConnections: pool.Size,
    busyConnections: pool.InUse,
    queuedRequests: pool.Waiting,
  };
}
```

From here on, models with `@Connection('shop')` (or no `@Connection`, since `shop` is the default) read and write the `sales` schema through this pool.

## How it works

`connect()` builds one `pg.Pool` per connection entry from `poolConfig()`, takes one client to prove the address and credentials, then marks the connection `Connected`. A failed first client fails the boot with `OrmException('Failed to connect to database for connection shop ...')`.

| Connection key | `pg.Pool` option |
| --- | --- |
| `Host`, `Port`, `User`, `Password`, `Database` | `host`, `port`, `user`, `password`, `database`; an unset key falls back to its `PG*` variable |
| `Pool.Max` (default `10`) | `max` |
| `Pool.Min` (default `0`) | `min` |
| `Pool.IdleTimeout` (default `30000`) | `idleTimeoutMillis` |
| `Pool.AcquireTimeout` (default `10000`) | `connectionTimeoutMillis`: how long a statement waits for a free client |
| `Options.Schema` | `SET search_path TO "<schema>"` on every new pooled client |
| (always) | `options: '<PGOPTIONS> -c TimeZone=UTC'`: every session runs in UTC |

- The driver reads only `Schema` and `CancelAbandonedStatements` from `Options`, and passes none of `Options` to `pg`. Every other key is ignored.
- `Resilience` sets the health probe and the retry loop. A statement is retried only when the transport failed (`ECONNRESET`, or a connection SQLSTATE such as `08006` or `57P01`), never inside a transaction. A write whose answer was lost with the connection is not sent again: the error reaches the caller; see [Retries](../01-connection-and-pooling.md#retries).
- Outside a transaction, a statement that got no answer from the server (a client-side timeout) is cancelled on the server and its client destroyed, so the next caller does not queue behind it. `Options.CancelAbandonedStatements: false` turns this off.

The full key list and the cancel rules are in [Connection and pooling](../01-connection-and-pooling.md); the probe and retry loop in [Observability and resilience](../../orm/13-observability-and-resilience.md).

## Variations

- **Several schemas in lookup order.** `Options: { Schema: ['tenant_acme', 'shared'] }` sets `search_path TO "tenant_acme", "shared"`. Unqualified tables resolve through the path, and `schema().tableInfo()` reads the first schema of the list that has the table. A client whose `SET search_path` fails is ended instead of used.
- **One connection per tenant schema.** Map a tenant list to entries that differ only in `Name` and `Options.Schema`; see the [multi-tenant example](../01-connection-and-pooling.md#run-every-connection-of-a-multi-tenant-service-in-its-own-schema).
- **TLS with a private CA, or a client certificate.** `pg` reads no CA file from the environment. Subclass `PostgresOrmDriver`, override `poolConfig()` and add `ssl` to `super.poolConfig()`; see [Connect over TLS with a private CA](../06-extending-the-driver.md#connect-over-tls-with-a-private-ca).
- **Read replicas.** Add `Replicas: [{ Host: process.env.DB_REPLICA_HOST }]` to the entry; each replica is merged over the primary's options and opened as its own driver. See [Read replicas](../../orm/24-read-replicas.md).
- **PgBouncer in transaction pooling mode.** The migration lock uses a session advisory lock, which such a pooler does not keep. Set `Migration: { Lock: { Mode: 'table' } }` on the entry. See [Migration lock](../01-connection-and-pooling.md#migration-lock).
- **Retry "too many connections".** Override `isRetryableError()` in a subclass to add SQLSTATE `53300`; see [Retry when the server is out of connections](../06-extending-the-driver.md#retry-when-the-server-is-out-of-connections).

## Pitfalls

- **`Options: { ssl: true }` or `Options: { statement_timeout: 5000 }`** is silently ignored. Use `PGSSLMODE` and `PGOPTIONS`, or a driver subclass.
- **`pg`'s `query_timeout` is not a server timeout.** The server keeps running the statement. Keep a server-side `statement_timeout` below any client-side timeout.
- **`Schema` is case-sensitive.** It is quoted as an identifier: `Schema: 'Sales'` is the schema `"Sales"`, not `sales`.
- **A missing schema is not an error at connect.** PostgreSQL skips a missing schema of the path, so statements fail later with `relation ... does not exist`. Create the schema before the first migration.
- **`Database` does not qualify tables.** A connection reaches one database. `.database('other')` on a query throws `NotSupported` when it compiles.
- **Too many connections.** Every process and every connection entry opens its own pool. Keep `Pool.Max` times the number of processes below the server's `max_connections`.

## See also

- [Connection and pooling](../01-connection-and-pooling.md)
- [Connections](../../orm/01-connections.md): every `db.Connections` key and `@Connection`
- [Migrations](../../orm/10-migrations.md)
- [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)
