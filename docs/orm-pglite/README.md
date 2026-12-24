# `@spinajs/orm-pglite`

PostgreSQL in the Node process, without a server. `PgliteOrmDriver` is the postgres driver (`@spinajs/orm-postgres`) over
[PGlite](https://pglite.dev), a WASM build of PostgreSQL (`@electric-sql/pglite` 0.5.10, PostgreSQL 18.6). Queries are compiled
by the same postgres compilers production uses, so a test on PGlite checks the SQL a server would run.

It is for tests, local development and small single-process tools. It does **not** open a second session, reconnect
after a failure, or let two processes open one data directory.

## Install

```sh
npm install @spinajs/orm @spinajs/orm-pglite
```

Importing `@spinajs/orm-pglite` registers the driver under `orm-driver-pglite`.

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

## Features

| Section | What it covers |
| --- | --- |
| [Connection](01-connection.md) | Configuration keys, `IPgliteDriverOptions` |
| [Differences from a server](02-differences-from-a-server.md) | Which results a test on PGlite proves; streams and query plans on one session |
| [Snapshots and shared instances](03-snapshots-and-shared-instances.md) | `dumpDataDir()`, `Options.LoadDataDir`, `Options.Shared` |
| [Extending the driver](04-extending-the-driver.md) | A driver subclass, the pool adapter |

Everything else (compilers, column types, upserts, transactions, error mapping) is the postgres driver's: see
[`@spinajs/orm-postgres`](../orm-postgres/README.md).

## Recipes

Step-by-step guides, from a local database without a server to a schema or a snapshot per test: [orm-pglite recipes](recipes/README.md).

## Related packages

- [`@spinajs/orm-postgres`](../orm-postgres/README.md): the driver this one extends, for a server.
- [`@spinajs/testing-orm`](../testing-orm/README.md): `createTestDatabase()`, a PGlite schema or snapshot per test.
- [`@spinajs/orm-sqlite`](../orm-sqlite/README.md): the other in-process database.
- [`@spinajs/orm`](../orm/README.md): models, query builders, transactions and migrations.
