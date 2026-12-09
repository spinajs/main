# Use Prisma for data access

Wrap one `PrismaClient` in a SpinaJS service and inject it where you query. The container opens the connection when the service first resolves and closes it on shutdown; controllers, validation and errors stay the SpinaJS ones.

## When to use

- The team already has a Prisma schema and its migrations.
- You want Prisma's generated types for queries, and SpinaJS for routing, validation, policies and the manifest.

## What you need

- Packages: `prisma`, `@prisma/client` and the driver adapter of the database, here `@prisma/adapter-pg` for PostgreSQL. Prisma 7 needs an adapter; `new PrismaClient()` without one fails.
- A schema with the `prisma-client-js` generator, and `prisma generate` in the build (or a `postinstall` script), so `@prisma/client` holds the generated types:

  ```prisma
  generator client {
    provider = "prisma-client-js"
  }

  datasource db {
    provider = "postgresql"
  }

  model Invoice {
    id     Int     @id @default(autoincrement())
    number String
    status String
    amount Decimal
  }
  ```

- The connection string in the app's configuration, eg. `prisma: { url: process.env.DATABASE_URL }`.

## Steps

1. A service that owns the client. `resolve()` connects, `dispose()` disconnects.

   ```ts sample title="src/services/prisma.ts"
   import { Config } from '@spinajs/configuration';
   import { AsyncService, Singleton } from '@spinajs/di';
   import { PrismaPg } from '@prisma/adapter-pg';
   import { PrismaClient } from '@prisma/client';

   @Singleton()
   export class Prisma extends AsyncService {
     @Config('prisma.url')
     protected Url: string;

     public Client: PrismaClient;

     public async resolve(): Promise<void> {
       this.Client = new PrismaClient({ adapter: new PrismaPg({ connectionString: this.Url }) });
       await this.Client.$connect();
       await super.resolve();
     }

     public async dispose(): Promise<void> {
       await this.Client.$disconnect();
     }
   }
   ```

2. Inject the service into a controller and query through its client.

   ```ts sample title="src/controllers/invoices.ts"
   import { Autoinject } from '@spinajs/di';
   import { BaseController, BasePath, Get, NotFound, Ok, Param } from '@spinajs/http';
   import { Prisma } from '../services/prisma.js';

   @BasePath('invoices')
   export class InvoicesController extends BaseController {
     @Autoinject()
     protected Db: Prisma;

     @Get(':id')
     public async get(@Param() id: number) {
       const invoice = await this.Db.Client.invoice.findUnique({ where: { id } });
       return invoice ? new Ok(invoice) : new NotFound({ message: `invoice ${id} not found` });
     }
   }
   ```

## How it works

- The container builds `Prisma` the first time something injects it, awaits `resolve()`, and caches the one instance. Every controller and service shares that client and its connection pool.
- `DI.dispose()` on shutdown calls `dispose()` on every cached service, which closes the pool.
- `@Param() id: number` is converted and validated before the action runs, so `findUnique` gets a number.

## Variations

- **The `prisma-client` generator.** It writes the client to the `output` path of the generator block instead of `@prisma/client`. Import `PrismaClient` from that path, eg. `../generated/prisma/client.js`; the service stays the same.
- **Another database.** Swap the adapter: `@prisma/adapter-mariadb`, `@prisma/adapter-better-sqlite3`, `@prisma/adapter-mssql`.
- **Transactions.** Call `this.Db.Client.$transaction(async (tx) => { … })` inside the action or a service method.

## Pitfalls

- **One client per process.** Each `PrismaClient` opens its own pool. Keep the default singleton lifetime; do not create a client per request or per controller.
- **Types out of date.** `@prisma/client` has the types of the last `prisma generate`. Run it in the build, after each schema change.
- **`amount` is a `Decimal`.** Prisma returns `Decimal` objects for `Decimal` columns; they serialize to strings in JSON.

## See also

- [Service lifecycle](../di/10-service-lifecycle.md): `AsyncService`, `resolve()` and `dispose()`.
- [Controllers and routing](../http/02-controllers-and-routing.md).
- [Integrations](README.md).
