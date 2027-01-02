# `@spinajs/orm-mysql`

The MySQL and MariaDB driver for [`@spinajs/orm`](../orm/README.md). It runs your models, queries and migrations through a `mysql2` connection pool, with one session time zone for all datetimes. A second driver in the package reaches a server behind an SSH bastion.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-mysql @spinajs/log
```

Importing the package registers `orm-driver-mysql` and, for a server behind a bastion, `orm-driver-mysql-ssh`. Import `@spinajs/log` once as well: `Orm` needs a registered logger to boot.

## Features

| Feature | What it does |
| --- | --- |
| [Connection](01-mysql-driver.md) | Set the pool, TLS and time zone; look up value types, errors, retries and migration lock |
| [SSH tunnel](02-ssh-tunnel.md) | Reach a database behind a bastion; write a driver that accepts an encrypted private key |
| [Transactions](03-transactions.md) | Group statements in one transaction, pick an isolation level, nest with savepoints |
| [Inserts and generated keys](04-inserts-and-generated-keys.md) | Read the keys of inserted rows; see which inserts, upserts and batches report none |
| [Table reflection](05-table-reflection.md) | Read the columns, types, defaults and keys of a table from the live database |
| [Schema, views and events](06-schema-views-and-events.md) | Create tables, views and events (run by `event_scheduler`); see why DDL cannot roll back |
| [Set membership and literal quoting](07-set-membership-and-literals.md) | Search set columns with `whereInSet()`; see how names and values are quoted |
| [Extending the driver](08-customizing-the-dialect.md) | Write a driver subclass that replaces one class, for one connection or for all |
| [Recipes](recipes/README.md) | Step-by-step guides: connect, use an SSH bastion, read generated keys and upsert |

## Quick start

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import '@spinajs/log';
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

## Not in this package

It has no `RETURNING`: generated keys come from `LAST_INSERT_ID()`, and some inserts [report none](04-inserts-and-generated-keys.md#which-keys-an-insert-reports). It has no row level security policies. The SSH driver accepts no passphrase for the private key; [SSH tunnel](02-ssh-tunnel.md#tunnelled-mysql-driver-custom-implementation) shows a subclass that does.

## At a glance

| Behaviour | MySQL |
| --- | --- |
| Driver string | `orm-driver-mysql`, `orm-driver-mysql-ssh` |
| Identifier quoting | `` `backticks` `` |
| `RETURNING` | Not supported: `returning()` throws `NotSupported` |
| Keys of a batch insert | From `LAST_INSERT_ID()` and `auto_increment_increment`, for a plain insert only; [otherwise none](04-inserts-and-generated-keys.md#which-keys-an-insert-reports) |
| Upsert | `ON DUPLICATE KEY UPDATE c = VALUES(c)`, one or more rows |
| Insert or ignore | `INSERT IGNORE`, one or more rows |
| Isolation levels | All four |
| Retries | Connection failures only, never inside a transaction; a write whose answer was lost [is not sent again](01-mysql-driver.md#retries) |
| DDL in a transaction | Does not roll back: MySQL commits before and after it |
| Datetime columns | `DATETIME(3)` and `TIMESTAMP(3)`, written in the zone of `TimeZone` (`UTC` by default) |
| `BIGINT` and `DECIMAL` read back | `BIGINT` as a number, exact up to 2^53 - 1; `DECIMAL` as a string |
| `driver.clock().now()` | `UTC_TIMESTAMP(3)`; `NOW(3)` when `TimeZone` is `SYSTEM` or an offset such as `+02:00` |
| Set membership, `whereInSet()` | `FIND_IN_SET` |
| Bound values per statement, `MaxBindings` | `65535`; a larger insert is split into several statements. `max_allowed_packet` limits a statement too |
| Errors | `UniqueViolation`, `ConstraintViolation`, `DataException` or `LockTimeout` by `errno` and SQLSTATE, else `OrmException` |
| Scheduled events | Supported; the server runs them only when `event_scheduler` is `ON` |
| Views | `OR REPLACE`, `ALGORITHM`, `SQL SECURITY`, every `CHECK OPTION`; no `IF NOT EXISTS`, no `TEMPORARY` |

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, query builder, migrations and the driver contract.
- [`@spinajs/orm-sql`](../orm-sql/README.md): the shared SQL compilers and statements this driver registers.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md): the other SQL dialects, for comparison.
