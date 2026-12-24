# `@spinajs/orm-pglite`

PostgreSQL inside your Node process, without a server: for tests, local development and small single-process tools. It runs the postgres driver over [PGlite](https://pglite.dev), a WASM build of PostgreSQL, so a test checks the SQL a server would run.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-pglite
```

Importing `@spinajs/orm-pglite` registers the driver under `orm-driver-pglite`.

## Features

| Feature | What it does |
| --- | --- |
| [Connection](01-connection.md) | Keep the database in memory or in a directory, choose its schema, set the wait limit |
| [Differences from a server](02-differences-from-a-server.md) | See which results of a test on PGlite hold on a server, and which tests need a server |
| [Snapshots and shared instances](03-snapshots-and-shared-instances.md) | Start a database as a copy of a saved one, or run many schemas on one instance |
| [Extending the driver](04-extending-the-driver.md) | Write a subclass that prepares the database on connect, or open PGlite yourself |
| [Recipes](recipes/README.md) | Step-by-step guides: develop without a server, a schema or a snapshot per test |

## Quick start

```ts sample
import '@spinajs/orm-pglite';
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
        // PGlite creates ./data/pg, but not ./data
        Connections: [{ Name: 'main', Driver: 'orm-driver-pglite', Filename: './data/pg', Options: { Schema: 'shop' } }],
      },
    });
  }
}

export async function countOpenOrders(): Promise<number> {
  // fails on pending migrations: run `npx spinajs migrate-up` first
  const orm = await DI.resolve(Orm);

  return orm.Connections.get('main')!.select().from('orders').where('Status', 'open').selectCount();
}
```

## Not in this package

It does not open a second session, so a test of lock waits or of a concurrent commit needs a server. It does not run a failed statement again, and it does not support two processes on one data directory. Compilers, column types, upserts, transactions and error mapping come from [`@spinajs/orm-postgres`](../orm-postgres/README.md).

## At a glance

| Behaviour | PGlite |
| --- | --- |
| Driver string | `orm-driver-pglite` |
| Identifier quoting | `"double quotes"` |
| `RETURNING` | supported |
| Keys of a batch insert | one per inserted row, from `RETURNING` |
| Upsert | `ON CONFLICT (cols) DO UPDATE SET c = EXCLUDED.c` |
| Insert or ignore | `ON CONFLICT DO NOTHING` |
| Isolation levels | all four accepted; with [one session](02-differences-from-a-server.md#what-differs) they never show a difference |
| Retries | none: a failed statement is not sent again |
| DDL in a transaction | yes, rolled back with it |
| Datetime columns | `dateTime()` / `timestamp()` create `TIMESTAMPTZ(3)`; values are written as ISO 8601 in UTC |
| `BIGINT` and `DECIMAL` read back | strings |
| `driver.clock().now()` | `CURRENT_TIMESTAMP` (transaction start) |
| Set membership, `whereInSet()` | `LIKE` on the comma-joined text of a `SET` column |
| Bound values per statement, `MaxBindings` | `MaxBindings` `65535`; a larger insert is split |
| Errors | `UniqueViolation`, `ConstraintViolation` and `DataException` by SQLSTATE, else `OrmException` |
| Scheduled events | not supported: `createEvent()` / `dropEvent()` throw `MethodNotImplemented` |
| Views | `OR REPLACE`, `TEMPORARY`, `security()`, `CHECK OPTION`; no `IF NOT EXISTS`, no `ALGORITHM` |

## Related packages

- [`@spinajs/orm-postgres`](../orm-postgres/README.md): the driver this one extends, for a server.
- [`@spinajs/testing-orm`](../testing-orm/README.md): `createTestDatabase()`, a PGlite schema or snapshot per test.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md): the other in-process database.
- [`@spinajs/orm`](../orm/README.md): models, query builders, transactions and migrations.
