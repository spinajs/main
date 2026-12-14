# Start every test from a copy of a migrated database

With the default strategy every test runs all migrations and seeds again. `strategy: 'template'` runs them once per process, dumps the result, and gives every test app its own PGlite instance loaded from that dump.

## When to use

- The migration run or its `data()` seeds take long: many tables, large reference data, seeds that go through services.
- Two apps of one test must not wait for each other's transactions: each copy is a separate PGlite instance with its own session.
- Seeds read the app's configuration, and the configuration a test app runs with is not the one they need.

## What you need

- Packages: `@spinajs/testing-orm`, `@spinajs/testing`, `@spinajs/orm`
- Every migration imported before the first `createTestDatabase()` of the process, for example from a file in mocha's `--require` list.
- The setup of [Give each test its own migrated database](01-fresh-database-per-test.md); only the options change.

## Steps

1. Pass `strategy: 'template'`. The first call of the process boots a throwaway app on its own PGlite, migrates and seeds it, and dumps it to a tarball in the temp directory; later calls reuse that tarball.
2. Boot the test app on `db.config` as usual. Its connection loads its own copy of the dump.
3. Call `db.migrate(app.container)`. It finds the template's migrations applied and runs only migrations registered after the template was taken.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Connection, InsertBehaviour, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';
import { createTestDatabase, type TestDatabase } from '@spinajs/testing-orm';

@Connection('default')
@Model('currencies')
class Currency extends ModelBase<Currency> {
  @Primary()
  public Code: string;

  public Name: string;
}

@Migration('default')
export class CreateCurrencies_2026_12_13_13_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('currencies', (table) => {
      table.string('Code', 3).primaryKey();
      table.string('Name', 64).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('currencies').ifExists();
  }

  public async data(): Promise<void> {
    for (const row of [
      { Code: 'EUR', Name: 'Euro' },
      { Code: 'PLN', Name: 'Polish zloty' },
    ]) {
      await Currency.insert(row, InsertBehaviour.InsertOrIgnore);
    }
  }
}

describe('currencies', function () {
  this.timeout(60000);

  let db: TestDatabase;
  let app: TestApp;

  beforeEach(async () => {
    db = await createTestDatabase({ strategy: 'template' });
    app = await createTestApp({ config: { db: { Connections: [db.config] } } });
    await db.migrate(app.container);
  });

  afterEach(async () => {
    await app.dispose();
    await db.dispose();
  });

  it('starts with the seeded rows', async () => {
    const codes = (await Currency.all()).map((c) => c.Code).sort();
    expect(codes).to.deep.equal(['EUR', 'PLN']);
  });

  it('writes to its own copy', async () => {
    await Currency.insert({ Code: 'USD', Name: 'US dollar' });
    expect(await Currency.all()).to.have.length(3);
  });

  it('does not see the copy of the test before', async () => {
    expect(await Currency.all()).to.have.length(2);
  });
});
```

## How it works

- The template is built once per connection name and configuration class, and only the first call waits for it: one PGlite start, one migration run with its seeds, one dump. A build that fails is not kept; the next call tries again and reports its own error.
- `db.config` is `{ Driver: 'orm-driver-pglite', Name, Options: { LoadDataDir } }`. Each connection opened with it loads its own copy, about 0.3-0.7 s on a Windows dev box.
- `dispose()` does nothing for a template: the copy lives in the app's connection. Keep the call, so switching the strategy back needs no other change.
- The tarballs are deleted when the process exits.

Measured boots of both strategies, and the reason the default is `schema`: [Test databases: speed](../01-test-databases.md#speed). `npm run bench` in `packages/testing-orm` measures them on your machine.

## Variations

- **Seeds that read configuration.** The template boot runs with `FrameworkConfiguration`, so it reads the project's config files. Pass `configuration` when the app has its own configuration class; its connection of the same name is replaced by the template's PGlite. One template is built per class.

  ```ts sample
  import { FrameworkConfiguration } from '@spinajs/configuration';
  import { createTestDatabase, type TestDatabase } from '@spinajs/testing-orm';

  class ShopConfiguration extends FrameworkConfiguration {
    public async resolve(): Promise<void> {
      await super.resolve();
      this.set('shop.currencies', ['EUR', 'PLN']);
    }
  }

  export function shopDatabase(): Promise<TestDatabase> {
    return createTestDatabase({ strategy: 'template', configuration: ShopConfiguration });
  }
  ```

- **A named connection.** `createTestDatabase({ strategy: 'template', connection: 'reporting' })` builds a template of the `reporting` connection's migrations.

## Pitfalls

- **A migration imported after the first call** is not in the template. `migrate()` then runs it in every test, and the time the template saves is gone. Import all migrations before the first `createTestDatabase()`.
- **The first template call while a root test app is live.** The template build boots a root test app of its own and fails with `a root app is already live`. Call `createTestDatabase()` before `createTestApp()`, as above.
- **`migrate: false` with a template** is rejected with `InvalidArgument`: a template is a migrated database. Use the default `schema` strategy for an empty one.
- **Expecting it to be faster per test.** Loading a copy takes longer than creating a schema on the shared instance. The template pays off when the migration run and its seeds are what is slow.

## See also

- [Test databases](../01-test-databases.md)
- [Give each test its own migrated database](01-fresh-database-per-test.md)
- [`@spinajs/orm-pglite`](../../orm-pglite/README.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
