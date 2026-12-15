# Use TypeORM for data access

Hold a TypeORM `DataSource` in a SpinaJS service, and give the services that query it the repositories they need. The container initializes the data source when it first resolves and destroys it on shutdown.

## When to use

- The team already has TypeORM entities and migrations.
- You want TypeORM repositories for data access, and SpinaJS for routing, validation, policies and the manifest.

## What you need

- Packages: `typeorm` and the database driver, here `pg` for PostgreSQL.
- The connection string in the app's configuration, eg. `typeorm: { url: process.env.DATABASE_URL }`.

## Steps

1. An entity. Give every column its database type: without it, TypeORM reads the type from decorator metadata, which a build without `emitDecoratorMetadata` does not emit.

   ```ts sample title="src/entities/invoice.ts"
   import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

   @Entity('invoices')
   export class Invoice {
     @PrimaryGeneratedColumn('increment')
     public id: number;

     @Column('varchar')
     public number: string;

     @Column('varchar')
     public status: string;

     @Column('numeric')
     public amount: string;
   }
   ```

2. A service that owns the data source, one per connection.

   ```ts sample title="src/services/database.ts"
   import { Config } from '@spinajs/configuration';
   import { AsyncService, Singleton } from '@spinajs/di';
   import { DataSource } from 'typeorm';
   import { Invoice } from '../entities/invoice.js';

   @Singleton()
   export class Database extends AsyncService {
     @Config('typeorm.url')
     protected Url: string;

     public Source: DataSource;

     public async resolve(): Promise<void> {
       this.Source = new DataSource({ type: 'postgres', url: this.Url, entities: [Invoice] });
       await this.Source.initialize();
       await super.resolve();
     }

     public async dispose(): Promise<void> {
       await this.Source.destroy();
     }
   }
   ```

3. A service that queries through a repository. Controllers inject this service, not the data source.

   ```ts sample title="src/services/invoices.ts"
   import { Autoinject, Singleton } from '@spinajs/di';
   import { Repository } from 'typeorm';
   import { Invoice } from '../entities/invoice.js';
   import { Database } from './database.js';

   @Singleton()
   export class Invoices {
     @Autoinject()
     protected Db: Database;

     protected get Repository(): Repository<Invoice> {
       return this.Db.Source.getRepository(Invoice);
     }

     public unpaid(): Promise<Invoice[]> {
       return this.Repository.find({ where: { status: 'unpaid' }, order: { id: 'DESC' }, take: 50 });
     }

     public byId(id: number): Promise<Invoice | null> {
       return this.Repository.findOneBy({ id });
     }
   }
   ```

## How it works

- The container awaits `Database.resolve()` before it injects the instance anywhere, so `Source` is initialized when `Invoices` first uses it.
- `DI.dispose()` on shutdown calls `dispose()` on every cached service, which closes the pool.
- `getRepository()` returns the data source's cached repository; calling it per query costs nothing.

## Variations

- **Two databases.** Add a second service with its own `DataSource`, eg. `ReportingDatabase`, and inject the one each service needs.
- **Transactions.** `this.Db.Source.transaction(async (manager) => { … })`, and use `manager.getRepository(Invoice)` inside it.
- **Migrations.** Pass `migrations` to the `DataSource` and run `this.Source.runMigrations()` in `resolve()`, or keep the TypeORM CLI in the deploy step.

## Pitfalls

- **`numeric` columns come back as strings.** `pg` returns `numeric` as a string to keep its precision, so `amount` is typed `string`.
- **`synchronize: true`.** It changes the schema at every start; keep it out of production.
- **One data source per connection.** Each `DataSource` opens a pool. Keep the services singletons.

## See also

- [Service lifecycle](../di/10-service-lifecycle.md): `AsyncService`, `resolve()` and `dispose()`.
- [Prisma](prisma.md) and [Drizzle](drizzle.md): the same pattern with other libraries.
- [Integrations](README.md).
