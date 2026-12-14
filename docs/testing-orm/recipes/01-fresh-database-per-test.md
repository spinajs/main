# Give each test its own migrated database

A test that writes rows must not see the rows of the test before it. `createTestDatabase()` hands every test a new, empty PostgreSQL schema on an in-process PGlite; `migrate()` runs your real migrations and seeds into it, and `dispose()` drops it. No database server, no truncate scripts.

## When to use

- Your services read and write through ORM models and you want to test them against real SQL.
- Tests must start from the same data: the tables your migrations create and the rows their `data()` seeds insert.
- You want the boot of a test app to check the migrations as production does, instead of skipping that check.

## What you need

- Packages: `@spinajs/testing-orm`, `@spinajs/testing`, `@spinajs/orm` (dev dependencies). `@spinajs/testing-orm` brings `@spinajs/orm-pglite` and registers its driver.
- Your migrations imported (or found in `system.dirs.migrations`) before the test app boots. See [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md).
- A mocha timeout of several seconds: the first test database of a process starts PGlite, about 2 s.

## Steps

1. In `beforeEach`, call `createTestDatabase()` first. It returns a `db.Connections` entry (`db.config`) for a schema no other test uses.
2. Create the test app with that entry in its configuration.
3. Call `db.migrate(app.container)` before anything in the app resolves the `Orm`. It applies the pending migrations, runs their `data()` seeds and resolves with the `Orm` the app then uses.
4. In `afterEach`, dispose the app first, then the database. `db.dispose()` drops the schema.

```ts sample
import 'mocha';
import { expect } from 'chai';
import { Connection, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary } from '@spinajs/orm';
import { createTestApp, type TestApp } from '@spinajs/testing';
import { createTestDatabase, type TestDatabase } from '@spinajs/testing-orm';

@Connection('default')
@Model('todos')
class Todo extends ModelBase<Todo> {
  @Primary()
  public Id: number;

  public Title: string;
}

@Migration('default')
export class CreateTodos_2026_12_13_10_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('todos', (table) => {
      table.increments('Id');
      table.string('Title', 255).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('todos').ifExists();
  }

  public async data(): Promise<void> {
    await Todo.create({ Title: 'Read the docs' });
  }
}

describe('todos', function () {
  this.timeout(30000);

  let db: TestDatabase;
  let app: TestApp;

  beforeEach(async () => {
    db = await createTestDatabase();
    app = await createTestApp({ config: { db: { Connections: [db.config] } } });
    await db.migrate(app.container);
  });

  afterEach(async () => {
    await app.dispose();
    await db.dispose();
  });

  it('starts with the seeded row', async () => {
    const todos = await Todo.all();
    expect(todos.map((t) => t.Title)).to.deep.equal(['Read the docs']);
  });

  it('may write', async () => {
    await Todo.create({ Title: 'Write a test' });
    expect(await Todo.all()).to.have.length(2);
  });

  it('does not see the rows of the test before', async () => {
    expect(await Todo.all()).to.have.length(1);
  });
});
```

## How it works

- The first `createTestDatabase()` of a process starts one shared PGlite instance. Every call returns a connection entry with its own schema name (`tdb_<pid>_<random>`) on that instance, so a new database costs no PGlite start, only the app boot and the migration run.
- The test app's boot never migrates. Its `Orm` checks the migrations and would fail with `PendingMigrationsException`; `db.migrate()` runs `migrateTestDatabase()` from `@spinajs/orm/testing` first, through the migration tool of that container, and that `Orm` becomes the app's `Orm`.
- `createTestDatabase()` also restarts the sequence numbers of every [model factory](02-create-test-rows-with-factories.md).
- The instance has one session. Its pool hands it to one connection at a time and switches `search_path` to that connection's schema first, so two apps live at once never mix schemas; a transaction holds the session until it ends.

Details: [Test databases](../01-test-databases.md), [Migrations: tests](../../orm/10-migrations.md#tests), [`@spinajs/orm-pglite`](../../orm-pglite/README.md).

## Variations

- **With `useTestApp`.** mocha runs the hooks of one `describe` in the order they were added, so the database is created before the app and dropped after it:

  ```ts sample
  import 'mocha';
  import { useTestApp } from '@spinajs/testing';
  import { createTestDatabase, type TestDatabase } from '@spinajs/testing-orm';

  describe('with useTestApp', function () {
    this.timeout(30000);

    let db: TestDatabase;

    beforeEach(async () => {
      db = await createTestDatabase();
    });

    const app = useTestApp(() => ({ config: { db: { Connections: [db.config] } } }));

    beforeEach(() => db.migrate(app().container));

    afterEach(() => db.dispose());

    it('has a migrated database', () => {
      // ...
    });
  });
  ```

- **Without the seeds.** `db.migrate(app.container, { seed: false })` applies the migrations but skips every `data()`, for a test that builds all its rows itself.
- **SQLite instead of PostgreSQL.** `createTestDatabase({ dialect: 'sqlite' })` returns a `:memory:` connection entry. Import `@spinajs/orm-sqlite` in the test so its driver is registered. The SQL is then SQLite's, not the one your PostgreSQL production runs. See [Test with an in-memory database](../../orm-sqlite/recipes/02-test-with-an-in-memory-database.md).
- **A named connection.** `createTestDatabase({ connection: 'reporting' })` names the entry `reporting`; migrations decorated `@Migration('reporting')` apply to it. For an app with two connections, call `createTestDatabase()` once per connection, put both entries in `db.Connections`, and call `migrate()` once: it runs the container's migration tool, which migrates every connection.
- **An empty database.** `createTestDatabase({ migrate: false })` returns a schema whose boot does not check the migrations (`Migration.Check: 'off'`). Resolve the `Orm` yourself instead of calling `migrate()`. A registered model without a table still fails the boot unless the configuration sets `db.StrictTableCheck: false`.

## Pitfalls

- **Resolving the `Orm` before `migrate()`.** The app boots it as an application does and fails with `PendingMigrationsException` naming the pending migration. A `resolve` list of `createTestApp` that reaches the `Orm`, or a service resolved in `beforeEach` before `migrate()`, counts.
- **Creating the database after the app.** The connection entry has to be in the app's configuration when it boots. Call `createTestDatabase()` first.
- **Dropping the schema while the app runs.** Dispose the app, then the database.
- **`NODE_ENV` or `APP_ENV` set to production.** `migrate()` refuses with `OrmException`: it is a test helper. Unset them for the test run.
- **Two independent sessions.** All schemas share one PGlite session, so a test of lock waits or of isolation between two concurrent transactions needs a PostgreSQL server.

## See also

- [Test databases](../01-test-databases.md)
- [Boot a fresh app for each test](../../testing/recipes/01-fresh-app-per-test.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- [Create test rows with model factories](02-create-test-rows-with-factories.md)
- [Start every test from a copy of a migrated database](04-copy-a-migrated-template.md)
