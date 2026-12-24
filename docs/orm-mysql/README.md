# `@spinajs/orm-mysql`

The MySQL and MariaDB driver for [`@spinajs/orm`](../orm/README.md), built on [`@spinajs/orm-sql`](../orm-sql/README.md) and `mysql2`. It ships `MySqlOrmDriver` (`orm-driver-mysql`) and `MySqlSSHOrmDriver` (`orm-driver-mysql-ssh`), which tunnels the pool through an SSH bastion.

`Encoding` becomes the `mysql2` `charset`, and `Options` is passed to `mysql2` as is, so TLS and similar settings need no subclass. `TimeZone` picks the session zone of the connection's datetimes: `UTC` (default) or an offset such as `+02:00` is set on every session, `SYSTEM` keeps the server's zone; it wins over a `timezone` in `Options`. It has no `RETURNING`; generated keys come from `LAST_INSERT_ID()`.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-mysql
```

## Features

| Feature | What it does |
| --- | --- |
| [MySQL driver](01-mysql-driver.md) | Connection pool, TLS, session time zone (`TimeZone`), statement execution, value types (`BIGINT`, `DECIMAL`, JSON), error mapping to `UniqueViolation` / `ConstraintViolation` / `DataException`, `driver.clock().now()`, retries, health probe, pool metrics; how to override `connect()` and the retry policy. |
| [SSH tunnel](02-ssh-tunnel.md) | `MySqlSSHOrmDriver`: the pool over a forwarded SSH channel, one forwarded channel per pooled connection; a driver that checks the bastion's host key. |
| [Transactions](03-transactions.md) | One pooled connection per transaction, savepoints, all four isolation levels, no retries inside. |
| [Inserts and generated keys](04-inserts-and-generated-keys.md) | `LAST_INSERT_ID()`, which keys `INSERT`, `INSERT IGNORE`, `REPLACE` and `ON DUPLICATE KEY UPDATE` report, batch keys and the `auto_increment_increment` step, the response mapper. |
| [Table reflection](05-table-reflection.md) | `schema().tableInfo()` and `MySqlCatalogReader`, `parseColumnDefault()`, `ResponseSchemaTypes`, the table-exists probe. |
| [Schema, views and events](06-schema-views-and-events.md) | Column types (`DATETIME(3)`, `TIMESTAMP(3)`), `ALTER TABLE`, table locks, views, scheduled events, non-transactional DDL. |
| [Set membership and literal quoting](07-set-membership-and-literals.md) | `FIND_IN_SET`, backslash-escaped literals, backtick identifiers, and `sql_mode` variants. |
| [Customizing the dialect](08-customizing-the-dialect.md) | Every class the driver registers, how to replace one per connection or everywhere, and what other packages read from the driver. |

## Recipes

Step-by-step guides for common tasks, from connecting and SSH bastions to generated keys and upserts without `RETURNING`: [orm-mysql recipes](recipes/README.md).

## Quick start

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import '@spinajs/orm-mysql';
import _ from 'lodash';

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'shop',
        Connections: [
          {
            Name: 'shop',
            Driver: 'orm-driver-mysql',
            Host: '127.0.0.1',
            Port: 3306,
            User: 'shop',
            Password: process.env.DB_PASSWORD ?? '',
            Database: 'shop',
            Pool: { Min: 2, Max: 20 },
          },
        ],
      },
    });
  }
}

export async function bootstrap(): Promise<Orm> {
  // importing @spinajs/orm-mysql registered 'orm-driver-mysql'; resolving fails on pending migrations, so run `npx spinajs migrate-up` first
  return await DI.resolve(Orm);
}
```

## At a glance

| Behaviour | MySQL |
| --- | --- |
| `RETURNING` | not supported; `returning()` throws `NotSupported` |
| Batch insert keys | from `LAST_INSERT_ID()` by the session's `auto_increment_increment`, plain multi-row inserts only; otherwise none |
| Isolation levels | all four |
| Retries | transport failures only, never inside a transaction; a write whose answer was lost [can be applied twice](01-mysql-driver.md#retries) |
| DDL in a transaction | no: implicit commit |
| Events | supported (`event_scheduler` must be `ON`) |
| Views | `OR REPLACE`, `ALGORITHM`, `SQL SECURITY`, every `CHECK OPTION`; no `IF NOT EXISTS`, no `TEMPORARY` |
| Set membership | `FIND_IN_SET` |
| `DECIMAL` values | strings |
| `BIGINT` values | numbers, exact only up to 2^53 - 1 ([Value types](01-mysql-driver.md#value-types)) |
| Session time zone | `TimeZone`: `UTC` by default; `UTC` or an offset is set on every connection, and a connection that cannot be pinned fails the acquire; `SYSTEM` keeps the server's zone (no `SET`) |
| `dateTime()` / `timestamp()` columns | `DATETIME(3)` / `TIMESTAMP(3)`; a `timestamp()` without `notNull()` is written `NULL`, so it stays nullable on MySQL 5.7 |
| `driver.clock().now()` | `UTC_TIMESTAMP(3)` by default; `NOW(3)` with `TimeZone: 'SYSTEM'` or an offset |
| Duplicate key | `UniqueViolation`; NOT NULL, FK and CHECK failures `ConstraintViolation`; a value the server refuses `DataException` |
| Bind-parameter limit | `MaxBindings` `65535`; `mysql2` interpolates on the client, so `max_allowed_packet` bounds a statement |
| `driver.Transactions.lockTableShared()` | `SELECT COUNT(*) ... FOR UPDATE` |

## Migration lock

The driver registers `MySqlMigrationLock` as the migration run lock ([Locking](../orm/31-running-migrations.md#locking)). `mySqlLockName(key)` (exported) returns the `GET_LOCK` name it takes for a lock key.

1. It takes `GET_LOCK('spinajs_mig_<sha1 of the lock key>', 0)`, polled, on a connection of its own from `openDedicatedConnection()`, outside the pool, with the connection attribute `program_name` set to `spinajs-migration-lock:<Name>` and `wait_timeout` raised to 2147483 s (about 24 days, the largest value every platform accepts), so a long migration does not idle it out. While held it is queried every `min(StaleAfter / 3, 30 s)`. GET_LOCK names are server-wide and limited to 64 characters, so the key, which names the database, is hashed. `MySqlSSHOrmDriver` opens that connection through its own SSH channel (`dedicatedConnectionOptions()`).
2. After `GET_LOCK` it also takes the lock-table row, so a process that takes only the row is kept out.
3. Before each migration it checks `IS_USED_LOCK(name) = CONNECTION_ID()` on that connection. If the connection was killed, the run stops with `MigrationLockLostException`.
4. `release()` runs `RELEASE_LOCK(name)` and ends the connection.
5. mysql2's `FOUND_ROWS` flag does not matter to the lock. The lock-table row's refresh reads 0 affected rows as "another run took the row", but it always writes a new `AcquiredAt`, so it reports 1 with or without the flag.
6. `GET_LOCK` is local to one server. On a multi-primary cluster (Galera / Percona XtraDB Cluster, Group Replication in multi-primary mode) it does not keep out a run on another node: set `Migration.Lock.Mode: 'table'` there.

To see a holder: `SELECT IS_USED_LOCK('spinajs_mig_…')` returns the connection id, which `SHOW PROCESSLIST` lists. `SELECT PROCESSLIST_ID, ATTR_VALUE FROM performance_schema.session_connect_attrs WHERE ATTR_NAME = 'program_name' AND ATTR_VALUE LIKE 'spinajs-migration-lock:%'` lists every lock connection.

## Testing

Every file in `test/` except `mysql.test.ts` runs without a server:

```sh
cd packages/orm-mysql && npx mocha --config ../orm-sqlite/.mocharc.json test/errors.test.ts
```

`mysql.test.ts`, which `npm test` includes, and the integration tests need the MySQL container from the repository root. The integration run restarts that container (`docker restart`), so do not run it while something else uses it:

```sh
docker compose --profile test up -d mysql
cd packages/orm-mysql && npm run test:integration
```

The container publishes MySQL on host port `13306`, not `3306`, so it cannot collide with a local MySQL. `ORM_TEST_MYSQL_PORT` moves it. See the [repository README](../../README.md).

CI runs the integration tests on `mysql:8.0` and `mysql:5.7`, in the `mysql` job of `.github/workflows/migrations-mysql.yml`, on every
pull request that touches `orm`, `orm-sql`, `orm-mysql` or `queue`. The unit tests are not run there: `build.yml` skips
the package (`scripts/coverage/local-only.json`).

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, query builder, migrations and the driver contract.
- [`@spinajs/orm-sql`](../orm-sql/README.md): the shared SQL compilers and statements this driver registers.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md): the other SQL dialects, for comparison.
