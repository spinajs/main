# `@spinajs/orm-sqlite`

The SQLite driver for [`@spinajs/orm`](../orm/README.md). It runs your models, queries and migrations on a database file, or in memory for tests, through the `sqlite3` package. No server is needed. On a file, one handle writes and read-only handles run selects in parallel.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-sqlite
```

Importing the package registers the driver as `orm-driver-sqlite`.

## Features

| Feature | What it does |
| --- | --- |
| [Connection](01-connection.md) | Open a database file or an in-memory database; look up errors and table reflection |
| [Read handle pool](02-read-pool.md) | Run selects in parallel on read-only handles; needs a file, not `:memory:` |
| [Transactions](03-transactions.md) | Group writes in one transaction, nest with savepoints; one runs at a time |
| [Schema and DDL](04-schema-and-ddl.md) | Look up column types and defaults, change a column by table rebuild, see what is refused |
| [Inserts, upserts and `RETURNING`](05-inserts-and-upserts.md) | Insert, skip or replace rows, upsert with `ON CONFLICT`, read keys from `RETURNING` |
| [Query dialect](06-query-dialect.md) | See how sorting, joins, prefix search, long lists and paging are written; read a plan |
| [Extending the driver](07-extending-the-driver.md) | Write a driver subclass that replaces one class, for one connection or for all |
| [Recipes](recipes/README.md) | Step-by-step guides: a database file, in-memory test databases, parallel reads with WAL |

## Quick start

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Model, ModelBase, Orm, Primary } from '@spinajs/orm';
import '@spinajs/orm-sqlite';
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
            Driver: 'orm-driver-sqlite',
            Filename: './data/app.sqlite',
            Pool: { Max: 4 },
          },
        ],
      },
    });
  }
}

@Connection('main')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Email: string;
}

export async function listCustomers() {
  // installs the model statics; fails on pending migrations, so run `npx spinajs migrate-up` first
  await DI.resolve(Orm);
  return await Customer.where('Email', 'like', '%@example.com');
}
```

`Pool.Max: 4` gives one writer and three read-only handles; see [Read handle pool](02-read-pool.md).

## Not in this package

It does not create databases or the directory a database file lives in, run scheduled events or clone tables (`CREATE TABLE ... LIKE`). Every SQLite connection has one writer handle, so writes never run in parallel.

## At a glance

| Behaviour | SQLite |
| --- | --- |
| Driver string | `orm-driver-sqlite` |
| Identifier quoting | `` `backticks` `` |
| `RETURNING` | Supported on inserts and upserts |
| Keys of a batch insert | Every key, from the `RETURNING` rows |
| Upsert | `ON CONFLICT (...) DO UPDATE SET c = EXCLUDED.c`, one or more rows |
| Insert or ignore | `INSERT OR IGNORE`, one or more rows |
| Isolation levels | `SERIALIZABLE` only |
| Retries | `SQLITE_BUSY` only, without reopening the database, never inside a transaction |
| DDL in a transaction | Rolls back with the transaction |
| Datetime columns | `TEXT`, written as ISO 8601 in UTC |
| `BIGINT` and `DECIMAL` read back | Both as numbers; a whole number is exact up to 2^53 - 1 |
| `driver.clock().now()` | `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`, the text a datetime column holds |
| Set membership, `whereInSet()` | `instr` |
| Bound values per statement, `MaxBindings` | `32766`; a larger insert is split into several statements |
| Errors | `UniqueViolation` or `ConstraintViolation` by the message, else `OrmException`; no `DataException` |
| Scheduled events | Not supported: `createEvent()` and `dropEvent()` throw `MethodNotImplemented` |
| Views | `TEMPORARY`, `IF NOT EXISTS`; no `OR REPLACE`, `ALGORITHM`, `SQL SECURITY` or `CHECK OPTION` |

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, query builders, migrations and the abstract tokens this driver fills in. Start with [Connections](../orm/01-connections.md).
- [`@spinajs/orm-sql`](../orm-sql/README.md): `SqlDriver` and the shared `Sql*` compilers and statements this driver extends or reuses.
- [`@spinajs/orm-pglite`](../orm-pglite/README.md): PostgreSQL in the same process, for tests that need PostgreSQL SQL without a server.
- [`@spinajs/orm-mysql`](../orm-mysql/README.md), [`@spinajs/orm-mssql`](../orm-mssql/README.md): the other dialect drivers, for comparison.
- `@spinajs/di`: the container the driver and every compiler token are registered in.
