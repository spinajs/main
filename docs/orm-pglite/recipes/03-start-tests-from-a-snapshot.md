# Start each test from a migrated snapshot

Migrate and seed one PGlite database, save it as a tarball with `dumpDataDir()`, and open every test's database from that file with `Options.LoadDataDir`. Each test gets its own copy of the seeded data, and the migrations and seeds run once per process.

## When to use

- Seeds are large or slow (reference data, a demo catalogue), and running them before every test costs more than loading a copy.
- Tests change or delete seeded rows, and the next test must see them untouched.
- Every developer should start the app from the same demo database.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-pglite`, `@spinajs/testing` (for `createTestApp`)
- Migrations with `data()` seeds, registered with `@Migration('<connection>')`
- A test runner; the sample uses `mocha` and `chai`

## Steps

1. In `before`, boot a throwaway app on an in-memory PGlite connection and migrate it with `migrateTestDatabase()`. The seeds run here, once.
2. Take that connection from the `Orm`, call `dumpDataDir()` and write the tarball to a temporary directory. Dispose the app.
3. Before each test, boot the app with `Options.LoadDataDir` set to the file. The connection opens a new in-memory PGlite instance holding a copy of the snapshot. The migrations are recorded in it, so the app boots as an application does.

```ts sample
import 'mocha';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import { Connection, Migration, Model, ModelBase, Orm, OrmDriver, OrmMigration, Primary } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import type { PgliteOrmDriver } from '@spinajs/orm-pglite';
import '@spinajs/orm-pglite';
import { createTestApp, type TestApp } from '@spinajs/testing';

@Migration('main')
export class CreateCountries_2026_12_01_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('countries', (table) => {
      table.string('Code', 2).primaryKey();
      table.string('Name').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('countries');
  }

  public async data(): Promise<void> {
    if (!(await Country.where({ Code: 'PL' }).first())) {
      await Country.insert([new Country({ Code: 'PL', Name: 'Poland' }), new Country({ Code: 'DE', Name: 'Germany' })]);
    }
  }
}

@Connection('main')
@Model('countries')
export class Country extends ModelBase<Country> {
  @Primary()
  public Code: string;

  public Name: string;
}

function database(options: { LoadDataDir?: string }) {
  return { db: { DefaultConnection: 'main', Connections: [{ Name: 'main', Driver: 'orm-driver-pglite', Options: options }] } };
}

describe('countries', () => {
  let dir: string;
  let snapshot: string;
  let app: TestApp;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'countries-'));
    snapshot = join(dir, 'migrated.tar');

    const seeding = await createTestApp({ config: database({}) });
    try {
      const { orm } = await migrateTestDatabase(seeding.container);
      const driver = orm.Connections.get('main') as PgliteOrmDriver;
      writeFileSync(snapshot, new Uint8Array(await (await driver.dumpDataDir()).arrayBuffer()));
    } finally {
      await seeding.dispose();
    }
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    app = await createTestApp({ config: database({ LoadDataDir: snapshot }) });
    await app.resolve(Orm);
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('may delete a seeded country', async () => {
    await Country.destroy('DE');
    expect((await Country.all()).map((c) => c.Code)).to.deep.equal(['PL']);
  });

  it('sees every seeded country again', async () => {
    expect(await Country.all()).to.have.length(2);
  });
});
```

## How it works

- `PgliteOrmDriver.dumpDataDir()` returns PGlite's tarball of the whole database as a `Blob`: every schema, the tables, the rows and the migration tracking table. It waits for the session, like every statement.
- `Options.LoadDataDir` takes a file path or the `Blob` itself. `connect()` reads a path into a `Blob` and passes it to `PGlite.create()` as `loadDataDir`, so the new instance starts as a copy. With `Filename` unset the copy lives in memory, and nothing the test writes reaches the file.
- The tracking table in the copy lists every migration applied before the dump, so the boot check of `app.resolve(Orm)` finds nothing pending.

## Variations

- **Let `@spinajs/testing-orm` do it.** `createTestDatabase({ strategy: 'template' })` builds the snapshot on its first call, keeps one per configuration class, and returns the `LoadDataDir` entry. See [Test databases: Strategies](../../testing-orm/01-test-databases.md#strategies).
- **Migrations added after the snapshot.** Call `migrateTestDatabase(app.container)` in place of `app.resolve(Orm)`: it applies only the migrations the copy does not list, with their seeds.
- **A demo database for development.** Commit a tarball made the same way, and point a development connection at it with `LoadDataDir` and no `Filename`. Every start begins from the same data in memory.

## Pitfalls

- **Dumping inside a transaction.** `dumpDataDir()` waits for the one session, which the transaction holds. Call it outside any `transaction()` callback.
- **A loaded copy is not faster than a schema.** Every `LoadDataDir` connection starts a PGlite instance of its own. When the migrations and seeds are quick, a schema per test on one shared instance boots faster; see [Test against PostgreSQL without a server](02-test-without-a-postgres-server.md) and the numbers in [Test databases: Speed](../../testing-orm/01-test-databases.md#speed).
- **A stale snapshot.** A migration registered after the dump is pending in every copy, so `app.resolve(Orm)` fails the boot check. Rebuild the snapshot, or migrate each copy as above.
- **The snapshot path.** Keep the tarball in a directory the test creates under `os.tmpdir()`, and remove it in `after`.

## See also

- [`@spinajs/orm-pglite`: Snapshots](../03-snapshots-and-shared-instances.md#snapshots)
- [Test databases](../../testing-orm/01-test-databases.md)
- [Migrations: Tests](../../orm/10-migrations.md#tests)
- [Develop on PostgreSQL without a server](01-develop-without-a-postgres-server.md)
