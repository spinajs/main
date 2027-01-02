# `@spinajs/orm-postgres`

The PostgreSQL driver for [`@spinajs/orm`](../orm/README.md). It runs your models, queries and migrations through a [`pg`](https://node-postgres.com/) connection pool and writes them the PostgreSQL way: `RETURNING` keys, `ON CONFLICT` upserts, identity columns and row level security.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-postgres
```

Importing the package registers the driver as `orm-driver-postgres`.

## Features

| Feature | What it does |
| --- | --- |
| [Connection](01-connection-and-pooling.md) | Set the pool, schema and retries; look up pool metrics, errors and the migration lock |
| [Transactions](02-transactions.md) | Group statements in one transaction, pick an isolation level, nest with savepoints |
| [Queries and inserts](03-queries-and-inserts.md) | See the SQL a query becomes, upsert with `ON CONFLICT`, read keys from `RETURNING` |
| [Schema DDL and reflection](04-schema-ddl-and-reflection.md) | Look up column types and DDL, read the columns of a table, see what is refused |
| [Quoting and parameters](05-quoting-and-parameters.md) | Quote names and values in raw SQL; see how `?` becomes `$1` |
| [Extending the driver](06-extending-the-driver.md) | Write a driver subclass, for example for a private CA or another retry rule |
| [Customizing dialect compilers](07-customizing-dialect-compilers.md) | Write your own compiler, for example for microsecond timestamps or `pg_cron` jobs |
| [Row security, session settings and locks](08-row-security-session-settings-and-locks.md) | Filter rows with policies that read session settings; take row, table and advisory locks |
| [Recipes](recipes/README.md) | Step-by-step guides: connect, read keys and upsert, recover and retry transactions |

## Quick start

```ts sample
import '@spinajs/orm-postgres';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import _ from 'lodash';

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'main',
        Connections: [
          {
            Name: 'main',
            Driver: 'orm-driver-postgres',
            Host: '127.0.0.1',
            Port: 5432,
            User: 'app',
            Password: 'secret',
            Database: 'shop',
            Options: { Schema: 'public' },
            Pool: { Min: 2, Max: 20 },
          },
        ],
      },
    });
  }
}

export async function countOpenOrders(): Promise<number> {
  // fails on pending migrations: run `npx spinajs migrate-up` first
  const orm = await DI.resolve(Orm);
  const driver = orm.Connections.get('main')!;

  // SELECT COUNT(*) ... WHERE "status" = $1; selectCount() resolves with a number
  return driver.select().from('orders').where('status', 'open').selectCount();
}
```

## Not in this package

It does not pass driver options through to `pg`: of `db.Connections[].Options` it reads only `Schema` and `CancelAbandonedStatements`. TLS, `application_name` and session settings come from the `PG*` environment variables or from a [driver subclass](06-extending-the-driver.md#connect-over-tls-with-a-private-ca). It does not support scheduled events or `CREATE TABLE ... LIKE`.

## At a glance

| Behaviour | PostgreSQL |
| --- | --- |
| Driver string | `orm-driver-postgres` |
| Identifier quoting | `"double quotes"` |
| `RETURNING` | Supported on inserts and upserts |
| Keys of a batch insert | Every key, from the `RETURNING` rows |
| Upsert | `ON CONFLICT (...) DO UPDATE SET c = EXCLUDED.c`, one or more rows |
| Insert or ignore | `ON CONFLICT DO NOTHING`, one or more rows |
| Isolation levels | All four; PostgreSQL runs `READ UNCOMMITTED` as `READ COMMITTED` |
| Retries | Connection failures only, never inside a transaction; a write whose answer was lost [is not sent again](01-connection-and-pooling.md#retries) |
| DDL in a transaction | Rolls back with the transaction; `CREATE DATABASE` and `DROP DATABASE` cannot run in one |
| Datetime columns | `TIMESTAMPTZ(3)`, written as ISO 8601 in UTC |
| `BIGINT` and `DECIMAL` read back | Both as strings |
| `driver.clock().now()` | `CURRENT_TIMESTAMP`, the start of the transaction |
| Set membership, `whereInSet()` | `=` and `LIKE` on the comma-joined text |
| Bound values per statement, `MaxBindings` | `65535`; a larger insert is split into several statements |
| Errors | `UniqueViolation`, `ConstraintViolation`, `DataException` or `LockTimeout` by SQLSTATE, else `OrmException` |
| Scheduled events | Not supported: `createEvent()` and `dropEvent()` throw `MethodNotImplemented` |
| Views | `OR REPLACE`, `TEMPORARY`, `security()` from PostgreSQL 15, every `CHECK OPTION`; no `IF NOT EXISTS`, no `ALGORITHM` |

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, query builders, transactions and migrations this driver executes.
- [`@spinajs/orm-sql`](../orm-sql/README.md): `SqlDriver` and the shared `Sql*` compilers this driver extends or claims.
- [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md), [`@spinajs/orm-sqlite`](../orm-sqlite/README.md): the other dialects, for comparison.
