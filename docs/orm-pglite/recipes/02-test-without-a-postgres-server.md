# Test against PostgreSQL without a server

Run ORM tests on real PostgreSQL inside the test process. One PGlite instance is shared by the whole run, and each test gets an empty schema on it, migrated by the same migrations production uses. CI needs no database container, and the SQL under test is the SQL a server would run.

## When to use

- Tests of models, queries, relations and services whose production database is PostgreSQL.
- Behaviour SQLite does not show: PostgreSQL types and parsers, `RETURNING`, schemas, PostgreSQL error codes.
- A CI job that must not depend on a running PostgreSQL.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-pglite`, `@spinajs/testing` (for `createTestApp`)
- The migrations of the models under test, registered with `@Migration('<connection>')`
- A test runner; the sample uses `mocha` and `chai`

## Steps

1. Give every test connection the same `Options.Shared` name and a schema of its own. The first connection creates the PGlite instance; each later one only creates its schema.
2. Boot a test app with that connection, then call `migrateTestDatabase(app.container)` from `@spinajs/orm/testing`. It applies the migrations in the test's schema, runs their `data()` seeds and checks the model tables.
3. After the test, dispose the app, then drop the schema with `execOnSharedPglite()`.

```ts sample
import 'mocha';
import { randomBytes } from 'node:crypto';
import { expect } from 'chai';
import { Connection, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary, UniqueViolation } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { execOnSharedPglite } from '@spinajs/orm-pglite';
import { createTestApp, type TestApp } from '@spinajs/testing';

const INSTANCE = 'invoice-tests';

@Migration('main')
export class CreateInvoices_2026_12_01_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('invoices', (table) => {
      table.increments('Id');
      table.string('Number', 32).notNull().unique();
      table.decimal('Total', 12, 2).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('invoices');
  }
}

@Connection('main')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Number: string;

  public Total: string;
}

describe('invoices', () => {
  let schema: string;
  let app: TestApp;

  beforeEach(async () => {
    schema = `test_${randomBytes(4).toString('hex')}`;
    app = await createTestApp({
      config: {
        db: {
          DefaultConnection: 'main',
          Connections: [{ Name: 'main', Driver: 'orm-driver-pglite', Options: { Shared: INSTANCE, Schema: schema } }],
        },
      },
    });
    await migrateTestDatabase(app.container);
  });

  afterEach(async () => {
    await app.dispose();
    await execOnSharedPglite(INSTANCE, `DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  });

  it('rejects a second invoice with the same number', async () => {
    await Invoice.insert(new Invoice({ Number: 'FV/2026/001', Total: '1250.50' }));

    const error = await Invoice.insert(new Invoice({ Number: 'FV/2026/001', Total: '99.00' })).catch((err: unknown) => err);
    expect(error).to.be.instanceOf(UniqueViolation);
  });

  it('starts from an empty table', async () => {
    expect(await Invoice.all()).to.have.length(0);
  });
});
```

## How it works

- `PgliteOrmDriver.connect()` sees `Options.Shared` and takes the process-wide instance of that name, creating it on first use. It then runs `CREATE SCHEMA IF NOT EXISTS` for `Options.Schema`. Without `Schema` the connection runs in `public`.
- The instance has one session. Its pool hands the session to one connection at a time, in request order, and sets that connection's `search_path` first when the previous holder ran in another schema. So two apps of one process never mix their schemas.
- `migrateTestDatabase()` boots the `Orm` the way `npx spinajs migrate-up` does: no boot check, then `OrmMigrator.migrate()`, then the strict table check. Later resolves of the `Orm` in `app.container` get this `Orm`. See [Migrations: Tests](../../orm/10-migrations.md#tests).
- `app.dispose()` closes the connection and lets go of the instance. An instance nobody holds closes after a second, so it does not keep mocha alive. `execOnSharedPglite(name, sql)` runs on an open instance and resolves `false` when none of that name is open.
- Starting PGlite takes about 2 s on a dev box; a new schema costs only the app boot and the migrations. Numbers are in [Test databases: Speed](../../testing-orm/01-test-databases.md#speed).

## Variations

- **Let `@spinajs/testing-orm` do it.** `createTestDatabase()` returns this connection entry with a random schema, `migrate(container)` and a `dispose()` that drops the schema. See [Test databases](../../testing-orm/01-test-databases.md).
- **One database per suite.** Leave out `Options.Shared` and `Filename`: the connection opens a PGlite instance of its own in memory, and closing it throws the database away. Boot it in `before` and dispose it in `after`, since each instance pays the PGlite start.
- **Several schemas on one search path.** `Options.Schema: ['tenant_a', 'shared']` reads `tenant_a` first, then `shared`, and creates neither. `driver.optionsForSchemas(['tenant_b', 'shared'])` returns the options for a second connection on the same instance; it throws `NotSupported` when the options name no `Shared` instance. See [One instance, many schemas](../03-snapshots-and-shared-instances.md#one-instance-many-schemas).
- **Parallel files.** `mocha --parallel` runs files in separate processes, and each process opens its own instance.

## Pitfalls

- **A schema name shared between tests.** A fixed `Schema` keeps the previous test's rows if a drop failed. Give every test a new name, and drop it in `afterEach`.
- **Waiting on another connection inside a transaction.** A transaction keeps the one session from `BEGIN` to `COMMIT`. A statement on another connection of the instance, or a second app, waits for it and fails after `Pool.AcquireTimeout` (10000 ms by default).
- **A second session.** Lock waits, isolation against a concurrent commit and a second admin session cannot be tested on PGlite. Run those tests against a server.
- **The `Orm` was resolved first.** `migrateTestDatabase()` throws `OrmException` when something in the container resolved the `Orm` or `OrmMigrationGuard` before it. Call it right after `createTestApp()`.
- **Production environment.** The helper refuses to run when `NODE_ENV` is `production` or `APP_ENV` is `prod` or `production`.

## See also

- [Snapshots and shared instances](../03-snapshots-and-shared-instances.md): `Options.Shared` and its exports
- [Differences from a server](../02-differences-from-a-server.md): what one session changes
- [Test databases](../../testing-orm/01-test-databases.md): `createTestDatabase()` and its strategies
- [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)
- [Start each test from a migrated snapshot](03-start-tests-from-a-snapshot.md)
- [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md)
