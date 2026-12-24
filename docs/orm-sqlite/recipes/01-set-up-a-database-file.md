# Set up a SQLite database file

Point an `@spinajs/orm` connection at a SQLite file, create its tables with a migration and query it through a model. You get an embedded database with no server to run, enforced foreign keys and a pool of read handles.

## When to use

- A service, CLI tool or desktop app that keeps its data in one local file.
- A prototype that should move to MySQL or PostgreSQL later: models and migrations stay the same, only the connection entry changes.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-sqlite`, `@spinajs/configuration`
- A `db` section in your configuration; see [Connections](../../orm/01-connections.md#configuration) for the keys shared by all drivers.

## Steps

1. Install the ORM and the driver. The driver brings the `sqlite3` package with it.

```sh
npm install @spinajs/orm @spinajs/orm-sqlite
```

2. Add the connection to a config file, eg. `config/db.js`. `Driver: 'orm-driver-sqlite'` selects `SqliteOrmDriver`.

```js
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [
      {
        Name: 'main',
        Driver: 'orm-driver-sqlite',
        Filename: './data/app.sqlite',
        ForeignKeys: true,
        Pool: { Max: 4 },
      },
    ],
  },
};
```

| Key | What it does here |
| --- | --- |
| `Filename` | The database file, relative to the working directory. SQLite creates the file on first connect, but not its directory. |
| `ForeignKeys` | Runs `PRAGMA foreign_keys = ON` on every connect. SQLite does not enforce foreign keys without it. |
| `Pool.Max` | One writer handle plus `Max - 1` read-only handles for parallel `SELECT`s. The default is `10`. |

3. Write the migration that creates the table, and the model that reads it. Import `@spinajs/orm-sqlite` for its side effect in the module that boots the `Orm`: the import registers the driver under `orm-driver-sqlite`.

```ts sample
import { mkdirSync } from 'node:fs';
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, Orm, OrmDriver, OrmMigration, Primary, ReferentialAction, UniqueViolation } from '@spinajs/orm';
import '@spinajs/orm-sqlite';

@Migration('main')
export class CreateCustomers_2026_12_01_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customers', (table) => {
      table.increments('Id');
      table.string('Email', 320).notNull().unique();
      table.string('Name').notNull();
      table.dateTime('CreatedAt').notNull().default().dateTime();
    });

    await connection.schema().createTable('orders', (table) => {
      table.increments('Id');
      table.int('CustomerId').notNull();
      table.decimal('Total', 10, 2).notNull().default().value(0);
      table.foreignKey('CustomerId').references('customers', 'Id').onDelete(ReferentialAction.Cascade);
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('orders').ifExists();
    await connection.schema().dropTable('customers').ifExists();
  }
}

@Connection('main')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Email: string;

  public Name: string;
}

export async function boot() {
  mkdirSync('./data', { recursive: true });

  // fails while a migration is pending: run `npx spinajs migrate-up` first
  await DI.resolve(Orm);
}

export async function register(email: string, name: string): Promise<'created' | 'duplicate'> {
  try {
    await Customer.insert(new Customer({ Email: email, Name: name }));
    return 'created';
  } catch (err) {
    // the UNIQUE index on Email
    if (err instanceof UniqueViolation) {
      return 'duplicate';
    }

    throw err;
  }
}
```

4. Apply the migration, then start the application.

```sh
npx spinajs migrate-up
```

## How it works

- `DI.resolve(Orm)` resolves `orm-driver-sqlite` once per connection entry and calls `SqliteOrmDriver.connect()`. It expands `Filename` with `format()` from `@spinajs/configuration`, opens the writer handle, sets `PRAGMA foreign_keys = ON` and reads it back, then opens the read-only handles.
- Every write, schema change and transaction runs on the one writer handle. A `SELECT` outside a transaction goes to the next read handle, round-robin.
- The schema builder maps the ORM column types onto SQLite storage classes: `string` becomes `TEXT`, `dateTime` becomes ISO-8601 UTC text, `boolean` becomes `BOOLEAN` with a `CHECK (col IN (0, 1))`. See [Type mapping](../04-schema-and-ddl.md#type-mapping).
- A failed unique or primary-key check becomes `UniqueViolation`; a `NOT NULL`, `CHECK` or foreign-key failure becomes `ConstraintViolation` with its `kind`. See [Errors](../01-connection.md#errors).

## Variations

- **A path per environment or per user.** `Filename` accepts configuration placeholders: `./data/app-${env:APP_ENV}.sqlite` reads an environment variable, `${path:data}/my-app/app.sqlite` the user's data directory (`%LOCALAPPDATA%` on Windows, `~/Library/Application Support` on macOS, `~/.local/share` on Linux). An unknown placeholder becomes an empty string. The directory must exist before `Orm` resolves.
- **Roll back failed migrations.** SQLite DDL is transactional. Set `Migration: { Transaction: { Mode: MigrationTransactionMode.PerMigration } }` on the connection, and a migration that throws leaves no half-created tables behind. See [Transactions](../03-transactions.md#configuration).
- **Writer only.** `Pool: { Max: 1 }` opens no read handles. Use it for a database that only a background job touches.
- **Several files.** Add one connection entry per file and bind each model with `@Connection('<Name>')`. To join tables across files on one connection, attach the second file; see [Query an attached archive database](../01-connection.md#query-an-attached-archive-database).

## Pitfalls

- **The driver is not imported.** `Orm` throws `ORM connection driver orm-driver-sqlite not registered`. Import `@spinajs/orm-sqlite` in the boot module.
- **The directory is missing.** `connect()` rejects with `SQLITE_CANTOPEN`, wrapped in `OrmException('Failed to connect to database for connection main ...')`. Create it with `mkdirSync(dir, { recursive: true })` first.
- **Foreign keys off.** Without `ForeignKeys: true`, `ON DELETE CASCADE` does nothing and orphan rows are accepted. Rows stored before you turned it on are not checked.
- **Server keys.** `Host`, `Port`, `User`, `Password` and `Pool.Min` are ignored. `Database`, when set, prefixes every model query with that schema name, so leave it unset unless it is `main` or an attached database.
- **Column changes in migrations.** SQLite has no `ALTER COLUMN`: a `.modify()` rebuilds the table and must be the only change in its `alterTable()`, and a `NOT NULL` column added to a populated table needs a default. See [`ALTER TABLE` limitations](../04-schema-and-ddl.md#alter-table-limitations).

## See also

- [Connection and driver](../01-connection.md): every connection key, result shapes, error mapping
- [Schema and DDL](../04-schema-and-ddl.md): types, defaults, composite keys, table rebuilds
- [Migrations](../../orm/10-migrations.md): writing migrations, transaction modes
- [Running migrations](../../orm/31-running-migrations.md): `migrate-up`, the boot check
- [Models](../../orm/02-models.md)
- [Test against an in-memory database](02-test-with-an-in-memory-database.md)
