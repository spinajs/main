# Use Drizzle for data access

Keep a `pg` pool in a SpinaJS service and build the Drizzle database on it. Services inject it and write typed queries; the pool closes on shutdown.

## When to use

- You want SQL-shaped, typed queries without a model layer.
- The team already has a Drizzle schema and `drizzle-kit` migrations.

## What you need

- Packages: `drizzle-orm`, `pg` and `@types/pg` (PostgreSQL over node-postgres).
- The connection string in the app's configuration, eg. `drizzle: { url: process.env.DATABASE_URL }`.

## Steps

1. The schema, as Drizzle tables.

   ```ts sample title="src/db/schema.ts"
   import { numeric, pgTable, serial, varchar } from 'drizzle-orm/pg-core';

   export const invoices = pgTable('invoices', {
     id: serial('id').primaryKey(),
     number: varchar('number', { length: 32 }).notNull(),
     status: varchar('status', { length: 16 }).notNull(),
     amount: numeric('amount').notNull(),
   });
   ```

2. A service that owns the pool and the Drizzle database built on it.

   ```ts sample title="src/services/database.ts"
   import { Config } from '@spinajs/configuration';
   import { AsyncService, Singleton } from '@spinajs/di';
   import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
   import { Pool } from 'pg';
   import * as schema from '../db/schema.js';

   @Singleton()
   export class Database extends AsyncService {
     @Config('drizzle.url')
     protected Url: string;

     protected Pool: Pool;

     public Db: NodePgDatabase<typeof schema>;

     public async resolve(): Promise<void> {
       this.Pool = new Pool({ connectionString: this.Url });
       this.Db = drizzle(this.Pool, { schema });
       await super.resolve();
     }

     public async dispose(): Promise<void> {
       await this.Pool.end();
     }
   }
   ```

3. A service with a typed select.

   ```ts sample title="src/services/invoices.ts"
   import { Autoinject, Singleton } from '@spinajs/di';
   import { desc, eq } from 'drizzle-orm';
   import { invoices } from '../db/schema.js';
   import { Database } from './database.js';

   @Singleton()
   export class Invoices {
     @Autoinject()
     protected Database: Database;

     public unpaid() {
       return this.Database.Db.select({ id: invoices.id, number: invoices.number, amount: invoices.amount })
         .from(invoices)
         .where(eq(invoices.status, 'unpaid'))
         .orderBy(desc(invoices.id))
         .limit(50);
     }
   }
   ```

## How it works

- `new Pool()` connects lazily: the first query opens a connection, so `resolve()` does no I/O.
- The row type is inferred from the selected columns: `await invoices.unpaid()` gives `{ id: number; number: string; amount: string }[]`.
- `DI.dispose()` on shutdown calls `dispose()` on every cached service; `Pool.end()` waits for the checked-out clients and closes the pool.

## Variations

- **Relational queries.** With `schema` passed to `drizzle()`, `this.Database.Db.query.invoices.findMany({ … })` works as well.
- **Transactions.** `this.Database.Db.transaction(async (tx) => { … })`.
- **Fail at start.** Run `await this.Pool.query('select 1')` in `resolve()` to stop the boot when the database is unreachable.

## Pitfalls

- **`numeric` is a string.** `pg` returns `numeric` columns as strings to keep their precision.
- **One pool per process.** Keep the service a singleton; a pool per request runs out of connections.

## See also

- [Service lifecycle](../di/10-service-lifecycle.md): `AsyncService`, `resolve()` and `dispose()`.
- [Prisma](prisma.md) and [TypeORM](typeorm.md): the same pattern with other libraries.
- [Integrations](README.md).
