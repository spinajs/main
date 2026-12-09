# Test against an in-memory database

Run each test on a fresh SQLite database that lives only in memory, migrated and seeded by the same migrations production uses. Tests need no database server and no file to clean up.

## When to use

- Unit and integration tests of models, queries, relations and services that use the ORM.
- A CI job that must not depend on a running MySQL or PostgreSQL.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-sqlite`, `@spinajs/configuration`, `@spinajs/di`
- The migrations of the models under test, registered with `@Migration('<connection>')`
- A test runner; the sample uses `mocha` and `chai`

## Steps

1. Give the test run its own configuration with `Filename: ':memory:'`. Keep the connection `Name` your models use.
2. Before each test, clear the DI cache and call `migrateTestDatabase()` from `@spinajs/orm/testing`. It boots the `Orm`, applies every migration, runs their `data()` seeds and reads the model tables.
3. After each test, dispose the `Orm`. Closing the connection throws the database away.

```ts sample
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Connection, Migration, Model, ModelBase, Orm, OrmDriver, OrmMigration, Primary, UniqueViolation } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import { expect } from 'chai';
import _ from 'lodash';
import { afterEach, before, beforeEach, describe, it } from 'mocha';

class TestConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        DefaultConnection: 'main',
        Connections: [{ Name: 'main', Driver: 'orm-driver-sqlite', Filename: ':memory:', ForeignKeys: true }],
      },
    });
  }
}

@Migration('main')
export class CreateCustomers_2026_12_01_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customers', (table) => {
      table.increments('Id');
      table.string('Email', 320).notNull().unique();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('customers');
  }

  public async data(): Promise<void> {
    if (!(await Customer.where({ Email: 'admin@example.com' }).first())) {
      await Customer.insert(new Customer({ Email: 'admin@example.com' }));
    }
  }
}

@Connection('main')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Email: string;
}

describe('customers', () => {
  before(() => {
    DI.register(TestConfiguration).as(Configuration);
  });

  beforeEach(async () => {
    // a new Orm, so a new connection and an empty database
    DI.clearCache();
    await migrateTestDatabase();
  });

  afterEach(async () => {
    await DI.get(Orm)?.dispose();
  });

  it('starts with the seeded admin only', async () => {
    const all = await Customer.all();
    expect(all.map((c) => c.Email)).to.deep.equal(['admin@example.com']);
  });

  it('rejects a second account with the same e-mail', async () => {
    await Customer.insert(new Customer({ Email: 'ann@example.com' }));

    const error = await Customer.insert(new Customer({ Email: 'ann@example.com' })).catch((err: unknown) => err);
    expect(error).to.be.instanceOf(UniqueViolation);
  });
});
```

## How it works

- `:memory:` (and `''`, an anonymous temporary database) gives each connection a private database that exists while the connection is open. `DI.clearCache()` drops the cached `Orm`, so the next resolve opens a new connection on an empty database.
- `migrateTestDatabase()` boots the `Orm` the way `npx spinajs migrate-up` does: with the boot check off, then `OrmMigrator.migrate()`, then `reloadTableInfo()` under `db.StrictTableCheck`. Later `DI.resolve(Orm)` calls get this `Orm`. See [Tests](../../orm/10-migrations.md#tests).
- The driver opens no read handles on an in-memory database: each one would open its own empty database. Every statement runs on the writer handle.

## Variations

- **No seeds.** `migrateTestDatabase(DI.RootContainer, { seed: false })` applies the migrations and skips `data()`.
- **Tables by hand.** A harness that creates its tables with raw DDL instead of migrations sets `db.MigrationCheck: 'off'` (and `db.StrictTableCheck: false`), then resolves the `Orm` itself.
- **A file database.** To test behaviour that needs read handles, such as reads that run beside an open transaction or [WAL streaming](03-serve-reads-in-parallel.md), point `Filename` at a new file per run under `os.tmpdir()` and set `Pool.Max` above `1`. Delete the file after the run.

## Pitfalls

- **The `Orm` was resolved first.** `migrateTestDatabase()` refuses with `OrmException` when something in the container already resolved the `Orm` or `OrmMigrationGuard`. Call it before you build the HTTP app or resolve any service that injects the `Orm`, or call `DI.clearCache()` first.
- **Production environment.** The helper refuses to run when `NODE_ENV` is `production` or `APP_ENV` is `prod` or `production`.
- **Booting with `DI.resolve(Orm)` alone.** The boot check finds every migration pending on the empty database and the boot fails. Use `migrateTestDatabase()`, or turn the check off as above.
- **Waiting on another write inside a transaction.** With no read handles, every statement from outside an open transaction, reads included, waits until it ends. A transaction callback that awaits such a statement never resolves. Keep the work of one test inside one `transaction()` callback, or outside any.
- **`Pool.Max` and `Pool.Min` on `:memory:`** are ignored, and `stream()` pages by keyset instead of holding a cursor, so it needs an `order()`.

## See also

- [Migrations: Tests](../../orm/10-migrations.md#tests)
- [Transactions](../03-transactions.md): the writer gate and queued transactions
- [Set up a SQLite database file](01-set-up-a-database-file.md)
