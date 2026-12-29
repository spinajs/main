# Connect to MySQL or MariaDB

Point a `db.Connections` entry at `orm-driver-mysql` and every model, query and migration of `@spinajs/orm` runs on MySQL or MariaDB. This recipe sets up a production-ready connection: credentials from the environment, a sized pool, TLS, a fixed session time zone and the reconnect policy. It then checks that the connection is up.

## When to use

- A new application stores its data in MySQL 8, MySQL 5.7 or MariaDB.
- You move an existing connection from another driver to MySQL, or tune an existing MySQL connection (pool, TLS, time zone).

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-mysql`, `@spinajs/log`, `@spinajs/configuration`, `@spinajs/di`
- A database and a user that may create tables in it (migrations run as this user).
- Optional: the CA certificate of the server, when it requires TLS.

## Steps

1. Install the driver next to the ORM:

```sh
npm install @spinajs/orm @spinajs/orm-mysql @spinajs/log
```

2. Add the connection in your configuration class. Read credentials and the CA file path from environment variables; never put them in the file.

```ts sample
import { readFileSync } from 'fs';
import { FrameworkConfiguration } from '@spinajs/configuration';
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
            Driver: 'orm-driver-mysql',
            Host: process.env.DB_HOST ?? '127.0.0.1',
            Port: Number(process.env.DB_PORT ?? 3306),
            User: process.env.DB_USER ?? 'shop',
            Password: process.env.DB_PASSWORD ?? '',
            Database: 'shop',
            Encoding: 'utf8mb4',
            TimeZone: 'UTC',
            Pool: { Min: 2, Max: 20, IdleTimeout: 30000 },
            Resilience: { HealthCheckInterval: 15000, MaxRetries: 5, RetryDelay: 200, MaxRetryDelay: 5000 },
            Options: {
              connectTimeout: 5000,
              ...(caFile ? { ssl: { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } } : {}),
            },
          },
        ],
      },
    });
  }
}
```

3. Import `@spinajs/orm-mysql` once, before the ORM resolves. The import registers `orm-driver-mysql` (and `orm-driver-mysql-ssh`) in the container. Import `@spinajs/log` as well: `Orm` needs a registered logger to boot.
4. Apply the migrations with `npx spinajs migrate-up`. `Orm` refuses to start while migrations are pending.
5. Resolve `Orm` and check the connection. `ping()` runs `SELECT 1`; `poolMetrics()` reads the pool counters.

```ts sample
import { DI } from '@spinajs/di';
import { ConnectionState, Orm } from '@spinajs/orm';
import '@spinajs/log';
import '@spinajs/orm-mysql';

export async function shopDatabaseStatus() {
  const orm = await DI.resolve(Orm);
  const shop = orm.Connections.get('shop')!;
  const pool = shop.poolMetrics();

  return {
    connected: shop.Lifecycle.State === ConnectionState.Connected,
    reachable: await shop.ping(),
    openConnections: pool.Size,
    busyConnections: pool.InUse,
    queuedRequests: pool.Waiting,
  };
}
```

From here on, models with `@Connection('shop')` (or no `@Connection`, since `shop` is the default) read and write through this pool.

## How it works

`connect()` builds one `mysql2` pool per connection entry from `poolConfig()`, proves it with one test connection, then marks the connection `Connected`. A failed test connection fails the boot with `OrmException('Failed to connect to database for connection shop ...')`.

| Connection key | `mysql2` pool option |
| --- | --- |
| `Host`, `Port`, `User`, `Password`, `Database` | `host`, `port`, `user`, `password`, `database` |
| `Encoding` | `charset` |
| `Pool.Max` (default `10`) | `connectionLimit` |
| `Pool.Min` (default `0`) | `maxIdle`; with `0`, `maxIdle` is `Pool.Max` |
| `Pool.IdleTimeout` (default `30000`) | `idleTimeout` |
| `TimeZone` (default `UTC`) | `timezone`, plus `SET time_zone` on every new connection |
| `Options` | passed as is (`ssl`, `connectTimeout`, `decimalNumbers`, `flags`, ...) |

- The keys with their own setting win over the same key in `Options`; `timezone` always comes from `TimeZone`.
- With `TimeZone: 'UTC'` every new pooled connection runs `SET time_zone = '+00:00'` before it serves a statement, and `driver.clock().now()` compiles to `UTC_TIMESTAMP(3)`. A connection whose `SET` fails is destroyed and the statement that took it fails.
- `Resilience` sets the health probe and the retry loop. A statement is retried only when the transport failed (`ECONNRESET`, `PROTOCOL_CONNECTION_LOST`, a `fatal` `mysql2` error, ...), never inside a transaction, and never on a deadlock or lock wait timeout. A write whose answer was lost [is not sent again](../01-mysql-driver.md#retries): the error reaches the caller.

The full key list is in [Connection: Configuration](../01-mysql-driver.md#configuration); the probe and retry loop in [Observability and resilience](../../orm/13-observability-and-resilience.md).

## Variations

- **A schema that stores local wall-clock datetimes.** Set `TimeZone: 'SYSTEM'`: no `SET time_zone` is sent, and datetimes are written in the node process zone. The process and the server must then run in the same zone. A fixed offset such as `TimeZone: '+02:00'` pins every session to that offset instead. See [Dates and time zone](../01-mysql-driver.md#dates-and-time-zone).
- **Read replicas.** Add `Replicas: [{ Host: process.env.DB_REPLICA_HOST }]` to the entry; each replica is merged over the primary's options and opened as its own driver. See [Read replicas](../../orm/24-read-replicas.md).
- **A `mysql2` option computed at runtime in the driver.** Subclass `MySqlOrmDriver`, override `poolConfig()` and register the class under a new driver string. See [Connection setup: custom implementation](../01-mysql-driver.md#connection-setup-custom-implementation).
- **`DECIMAL` as numbers.** `Options: { decimalNumbers: true }` makes `mysql2` return numbers, which lose precision above 2^53. The generated response schema still says `string` until a driver subclass redeclares `ResponseSchemaTypes`; see [Response schema types: custom implementation](../05-table-reflection.md#response-schema-types-custom-implementation).
- **A multi-primary cluster** (Galera, Percona XtraDB Cluster, Group Replication multi-primary). The migration lock uses `GET_LOCK`, which is local to one node. Set `Migration: { Lock: { Mode: 'table' } }` on the entry. See [Migration lock](../01-mysql-driver.md#migration-lock).

## Pitfalls

- **`Server requested authentication using caching_sha2_password ...` at connect.** The connection has no TLS and `mysql2` does not fetch the key of the server unasked. Set `DB_CA_FILE` to use TLS; the other two ways, and when they are safe, are in [Login without TLS](../01-mysql-driver.md#login-without-tls).
- **`BIGINT` above 2^53 - 1 is rounded.** `mysql2` returns it as a number. Set `Options: { supportBigNumbers: true }` when ids can grow that large; see [Value types](../01-mysql-driver.md#value-types).
- **`Encoding: 'utf-8'`.** It is not a MySQL charset name; `connect()` rejects with `Unknown charset`. Use `utf8mb4` or a collation name such as `UTF8MB4_GENERAL_CI`.
- **A named zone.** `TimeZone: 'Europe/Warsaw'` fails the resolve with `OrmException`: only `UTC`, `SYSTEM` and offsets like `+02:00` are accepted.
- **`Pool.AcquireTimeout` does nothing here.** The pool queues requests without a limit, so a saturated pool shows up as latency, not errors. Watch `orm_pool_waiting` and `orm_pool_acquire_seconds`.
- **`Pool.Min` does not pre-open connections.** It only caps how many idle connections are kept.
- **Too many connections.** Every process and every connection entry opens its own pool. Keep `Pool.Max` times the number of processes below the server's `max_connections`.
- **Bindings in errors.** A failed statement throws `OrmException` with its bindings. Log it with care when they hold personal data.

## See also

- [Connection](../01-mysql-driver.md)
- [Connections](../../orm/01-connections.md): every `db.Connections` key and `@Connection`
- [Migrations](../../orm/10-migrations.md)
- [Reach MySQL through an SSH bastion](02-connect-through-ssh-bastion.md)
