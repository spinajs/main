# Develop on PostgreSQL without a server

Point an `@spinajs/orm` connection at `orm-driver-pglite` and a data directory: a PostgreSQL 18 build runs inside your Node process and keeps its data between restarts. Models, migrations and the generated SQL are the PostgreSQL ones, so production moves to a server by changing the connection entry only.

## When to use

- A developer machine or a demo that should not need Docker or an installed PostgreSQL.
- A project whose production database is PostgreSQL: local queries are compiled by the same compilers.
- A small single-process tool that wants PostgreSQL features (JSON, `RETURNING`, schemas) in a local folder.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-pglite` (it brings `@electric-sql/pglite` and `@spinajs/orm-postgres`), `@spinajs/configuration`
- Node 22 or later
- A `db` section in your configuration; see [Connections](../../orm/01-connections.md#configuration) for the keys every driver shares.

## Steps

1. Install the ORM and the driver.

```sh
npm install @spinajs/orm @spinajs/orm-pglite
```

2. Add the connection to a config file, eg. `config/db.js`.

```js
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-pglite',
        Filename: './data/pg',
        Options: { Schema: 'shop' },
      },
    ],
  },
};
```

| Key | What it does here |
| --- | --- |
| `Driver` | `orm-driver-pglite` selects `PgliteOrmDriver`, the postgres driver over PGlite. |
| `Filename` | The data directory. PGlite creates the directory, but not its parent. Unset or `':memory:'`, the database lives in memory and is gone when the connection closes. |
| `Options.Schema` | Created when missing and set as the session's `search_path`, as on a server. A list is used as the search path in order, and nothing is created. |

3. Write the migration that creates the table, and the model that reads it. Import `@spinajs/orm-pglite` in the module that boots the `Orm`: the import registers the driver under `orm-driver-pglite`.

```ts sample
import { mkdirSync } from 'node:fs';
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, Orm, OrmDriver, OrmMigration, Primary, UniqueViolation } from '@spinajs/orm';
import '@spinajs/orm-pglite';

@Migration('main')
export class CreateProducts_2026_12_01_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('products', (table) => {
      table.increments('Id');
      table.string('Sku', 64).notNull().unique();
      table.string('Name').notNull();
      table.json('Attributes');
      table.dateTime('CreatedAt').notNull().default().dateTime();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('products').ifExists();
  }
}

@Connection('main')
@Model('products')
export class Product extends ModelBase<Product> {
  @Primary()
  public Id: number;

  public Sku: string;

  public Name: string;
}

export async function boot() {
  // PGlite creates ./data/pg itself, but not ./data
  mkdirSync('./data', { recursive: true });

  // fails while a migration is pending: run `npx spinajs migrate-up` first
  await DI.resolve(Orm);
}

export async function addProduct(sku: string, name: string): Promise<'created' | 'duplicate'> {
  try {
    await Product.insert(new Product({ Sku: sku, Name: name }));
    return 'created';
  } catch (err) {
    if (err instanceof UniqueViolation) {
      return 'duplicate';
    }

    throw err;
  }
}
```

4. Stop the application, apply the migration, then start the application again. PGlite is single-user: the migration run and the application must not open the data directory at the same time.

```sh
npx spinajs migrate-up
```

5. For production, install `@spinajs/orm-postgres`, import it in place of `@spinajs/orm-pglite`, and give the connection entry of that environment a server. Models and migrations stay as they are.

```js
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-postgres',
        Host: 'db.internal',
        Port: 5432,
        User: 'shop',
        Password: process.env.DB_PASSWORD,
        Database: 'shop',
        Options: { Schema: 'shop' },
      },
    ],
  },
};
```

## How it works

- `PgliteOrmDriver` extends `PostgresOrmDriver`. Every compiler, value converter, type parser and error mapping of the postgres driver runs unchanged, so a unique key failure is a `UniqueViolation` and `numeric` comes back as a string, as on a server. See [What matches a server](../02-differences-from-a-server.md#what-matches-a-server).
- `connect()` calls `PGlite.create()` with `Filename` as the data directory, runs `SET TimeZone TO 'UTC'`, creates `Options.Schema` and sets the `search_path`. The instance is wrapped in a pool with one client: the one PGlite session.
- The migration lock is the lock-table row (`spinajs_migration_lock`). The postgres session lock needs a second session, which PGlite does not have.

What differs from `orm-driver-postgres` on a server:

| | `orm-driver-postgres` | `orm-driver-pglite` |
| --- | --- | --- |
| Sessions | A `pg` pool of up to `Pool.Max` | One. Outermost transactions queue (`supportedFeatures().concurrentTransactions` is `false`), other statements wait up to `Pool.AcquireTimeout` |
| A statement whose transport died | Re-run on a new connection; see [Retries](../../orm-postgres/01-connection-and-pooling.md#retries) | Never re-run: a new connection could be an empty database |
| `query.stream()` outside a transaction | `pg-cursor`, batch by batch | A `WITH HOLD` cursor that holds the whole result in memory |
| PostgreSQL version | Your server's | 18.6 (PGlite 0.5.10) |
| SQL dialect profile | `postgresql` | `pglite`, which types raw rows the same way |

## Variations

- **Faster writes.** `Options.RelaxedDurability: true` lets a query return before the file system flush. A crash can lose the last writes; use it where the data can be rebuilt.
- **Start from a prepared database.** `Options.LoadDataDir` takes a tarball made by `driver.dumpDataDir()`, so every developer starts from the same demo data; see [Start each test from a migrated snapshot](03-start-tests-from-a-snapshot.md).
- **Query plans.** `driver.explain(sql, bindings)` is the postgres `EXPLAIN (FORMAT JSON)`; see [Plans: postgres](../../orm/13-observability-and-resilience.md#plans-postgres).

## Pitfalls

- **The driver is not imported.** The `Orm` cannot create the connection `orm-driver-pglite`. Import `@spinajs/orm-pglite` in the boot module.
- **The parent directory is missing.** PGlite creates `./data/pg` with a non-recursive `mkdir`, so `./data` must exist.
- **Placeholders in `Filename`.** The driver hands `Filename` to PGlite as written. It expands no `${env:...}` or `${path:...}` placeholders, unlike the SQLite driver.
- **An in-memory database for the app.** With `Filename` unset the database starts empty on every boot, so the boot check finds every migration pending and the boot fails. Keep in-memory databases for tests; see [Test against PostgreSQL without a server](02-test-without-a-postgres-server.md).
- **A long transaction stops every request.** There is one session: while a transaction holds it, every other statement waits and fails after `Pool.AcquireTimeout` (10000 ms by default). Keep transactions short, and never await `explain()` or `dumpDataDir()` inside one.
- **Server keys.** `Host`, `Port`, `User`, `Password`, `Pool.Min` and `Pool.Max` change nothing: there is no server and one session.

## See also

- [Connection](../01-connection.md): every connection option
- [Differences from a server](../02-differences-from-a-server.md): what matches and what does not
- [`@spinajs/orm-postgres`: Connection and pooling](../../orm-postgres/01-connection-and-pooling.md)
- [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
