# Change the schema with a migration

Your models need tables, and tables change between releases. Write each change as a timestamped migration class, apply it with `npx spinajs migrate-up` as a deploy step, and let the application's boot refuse to start while a migration is still pending.

## When to use

- You create or change tables, columns or indexes.
- You need reference data (currencies, an admin account) present after every deploy.
- Your tests need a fresh, migrated database.

## What you need

- Packages: `@spinajs/orm`, a driver, `@spinajs/orm-cli` for the `spinajs migrate-*` commands
- A configured connection: see [Map a table to a model and query it](01-model-a-table-and-query-it.md)

## Steps

1. Scaffold the file. `migrate-create` stamps the class name with the current time:

   ```sh
   npx spinajs migrate-create --name CreateProducts
   ```

2. Write the change. `up()` and `down()` change the schema through the connection they receive; `data()` seeds rows once every migration of the run is applied and the models know their new columns.

   ```ts sample
   import { Connection, InsertBehaviour, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary } from '@spinajs/orm';

   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     public Sku: string;

     public Name: string;

     public Price: number;

     public Stock: number;
   }

   @Migration('default')
   export class CreateProducts_2026_12_03_09_00_00 extends OrmMigration {
     public async up(connection: OrmDriver): Promise<void> {
       await connection.schema().createTable('products', (table) => {
         table.increments('Id');
         table.string('Sku', 32).notNull().unique();
         table.string('Name', 255).notNull();
         table.decimal('Price', 10, 2).notNull();
         table.int('Stock').notNull();
         table.decimal('PurchasePrice', 10, 2);
         table.dateTime('CreatedAt').notNull();
         table.dateTime('UpdatedAt');
         table.dateTime('DeletedAt');
       });

       await connection.index().name('products_stock_idx').table('products').columns(['Stock']);
     }

     public async down(connection: OrmDriver): Promise<void> {
       await connection.schema().dropTable('products').ifExists();
     }

     public async data(): Promise<void> {
       const starters = [
         { Sku: 'TEA-01', Name: 'Green tea', Price: 4.5, Stock: 100 },
         { Sku: 'TEA-02', Name: 'Black tea', Price: 3.9, Stock: 100 },
       ];

       // runs again on every migrate-seed: skip rows whose unique Sku exists
       for (const row of starters) {
         await Product.insert(row, InsertBehaviour.InsertOrIgnore);
       }
     }
   }
   ```

3. Check and apply it, in your deploy step before the new version starts:

   ```sh
   npx spinajs migrate-status   # exit 1: CreateProducts_2026_12_03_09_00_00 is pending
   npx spinajs migrate-up       # applies it, re-reads the products model, runs data()
   ```

4. Migrate a test database explicitly, before anything resolves the `Orm`. `migrateTestDatabase()` refuses to run when `NODE_ENV` or `APP_ENV` says production.

   ```ts sample
   import { DI } from '@spinajs/di';
   import { Orm } from '@spinajs/orm';
   import { migrateTestDatabase } from '@spinajs/orm/testing';

   export async function freshTestDatabase(): Promise<Orm> {
     DI.clearCache();

     // migrates and seeds, then checks every model has its table
     const { orm } = await migrateTestDatabase(DI.RootContainer);
     return orm;
   }
   ```

   Point the test configuration at a throwaway database, such as SQLite with `Filename: ':memory:'`.

## How it works

1. `Orm.resolve()` discovers migrations from `system.dirs.migrations` (by default `src/migrations`, `lib/migrations`, `dist/migrations`, `build/migrations` and `migrations`), the app manifest, and every imported `@Migration()` class.
2. The class name is the migration's identity and its order: `<Name>_yyyy_MM_dd_HH_mm_ss`. A row per migration is kept in the `spinajs_migration` tracking table of its connection.
3. `migrate-up` boots in tool mode, takes a lock per connection so parallel deploys are safe ([two exceptions](../31-running-migrations.md#session-locks-postgres-mysql-and-mssql) on postgres, mysql and mssql), applies pending migrations in timestamp order across connections, re-reads the models whose tables changed, then runs the `data()` of the migrations it applied.
4. The application's own `DI.resolve(Orm)` applies nothing. Its boot check reads the tracking tables and fails with `PendingMigrationsException` while a migration is pending or failed (`db.MigrationCheck: 'fail'`, the default).

```mermaid
sequenceDiagram
  participant Deploy as Deploy step
  participant Cli as spinajs migrate-up
  participant Db as Database
  participant App as Application
  Deploy->>Cli: run
  Cli->>Db: lock, up() per pending migration, record rows
  Cli->>Db: data() seeds
  Deploy->>App: start
  App->>Db: boot check reads spinajs_migration
  Db-->>App: nothing pending, boot continues
```

Details: [Migrations](../10-migrations.md), [Schema builder](../09-schema-builder.md), [`@spinajs/orm-cli`](../../orm-cli/README.md).

## Variations

- Data for one environment only: name the file `SeedDemoCustomers_2026_12_03_10_00_00.local.ts`, or pass `@Migration('default', { Env: 'local' })`. It runs only where `APP_ENV` is `local`.
- Wrap migrations in transactions on engines with transactional DDL: `db.Connections[].Migration.Transaction.Mode` set to `PerMigration` or `PerRun`. Mark a statement that cannot run in a transaction (a concurrent index build) with `public transaction = false` on its migration.
- Generate a migration from the difference between your models and a database: `npx spinajs migrate-diff`. See [Generating migrations](../../orm-cli/09-generating-migrations.md).
- Preview a deploy: `npx spinajs migrate-up --dry-run` prints what would run and exits `1` when anything would.
- Roll back the last batch: `npx spinajs migrate-down`. A failed migration blocks its connection until `migrate-resolve` records whether the change reached the database.
- A desktop app with no deploy step migrates itself at launch with `resolveMigrationTool()` and `migrator.migrate()`. See [Deploying migrations](../31-running-migrations.md#deploying-migrations).

## Pitfalls

- A class name without the `_yyyy_MM_dd_HH_mm_ss` timestamp makes `Orm.resolve()` throw for the whole application. Never rename an applied migration: the name is the row key.
- Do not use models or services in `up()`: the models were read before `up()` created their table. Schema in `up()` through `connection`, model work in `data()`.
- `Model.insert(array, behaviour)` accepts only `InsertBehaviour.None` and throws otherwise. Seed row by row with `InsertOrIgnore`, as above, so a rerun does not duplicate rows.
- Do not migrate from the application's own start-up: every replica would wait for the migration lock before it serves. Run `migrate-up` once per deploy.
- Under `db.MigrationCheck: 'warn'` the app boots over pending migrations, but a model whose table does not exist still fails the boot through `db.StrictTableCheck`.

## See also

- [Migrations](../10-migrations.md)
- [Schema builder](../09-schema-builder.md)
- [Applying migrations](../../orm-cli/01-applying-migrations.md)
- [Map a table to a model and query it](01-model-a-table-and-query-it.md)
