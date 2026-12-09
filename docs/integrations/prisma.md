# Use Prisma for data access

Wrap one `PrismaClient` in a SpinaJS service and inject it where you query. The container opens the connection when the service first resolves and closes it on shutdown; controllers, validation and errors stay the SpinaJS ones.

## When to use

- The team already has a Prisma schema and its migrations.
- You want Prisma's generated types for queries, and SpinaJS for routing, validation, policies and the manifest.

## What you need

- Packages: `prisma`, `@prisma/client` and the driver adapter of the database, here `@prisma/adapter-pg` for PostgreSQL. Prisma 7 needs an adapter; `new PrismaClient()` without one fails.
- A schema, and `prisma generate` in the build (or a `postinstall` script). Use the `prisma-client` generator, the default in Prisma 7; its `output` is required, and the app imports `PrismaClient` from `client` under that folder:

  ```prisma
  generator client {
    provider = "prisma-client"
    output   = "../src/generated/prisma"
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

- The connection string in the app's configuration, eg. `prisma: { url: process.env.DATABASE_URL }`. The Prisma CLI (`prisma migrate`, `prisma db push`) does not read it: it takes the URL from `prisma.config.ts`.

The samples below import `PrismaClient` from `@prisma/client`, which only the `prisma-client-js` generator fills. That generator is deprecated in Prisma 7 and will be removed; it is used here so the samples are type-checked against generated types. With `prisma-client`, change that one import to the output folder, eg. `import { PrismaClient } from '../generated/prisma/client.js';`; the rest stays the same.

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
   import { ResourceNotFound } from '@spinajs/exceptions';
   import { BaseController, BasePath, Get, Ok, Param, Public } from '@spinajs/http';
   import { Prisma } from '../services/prisma.js';

   @BasePath('invoices')
   @Public('example: no authentication configured')
   export class InvoicesController extends BaseController {
     @Autoinject()
     protected Db: Prisma;

     @Get(':id')
     public async get(@Param({ type: 'integer', minimum: 1 }) id: number) {
       const invoice = await this.Db.Client.invoice.findUnique({ where: { id } });
       if (!invoice) throw new ResourceNotFound(`invoice ${id} not found`);
       return new Ok(invoice);
     }
   }
   ```

## How it works

- The container builds `Prisma` the first time something injects it, awaits `resolve()`, and caches the one instance. Every controller and service shares that client and its connection pool.
- `DI.dispose()` on shutdown calls `dispose()` on every cached service, which closes the pool.
- `id` is converted and checked against `{ type: 'integer', minimum: 1 }` before the action runs, so `findUnique` gets an `Int`. A plain `@Param() id: number` checks only that the value is numeric: `7.5` would reach Prisma, which refuses it with a 500.
- The thrown `ResourceNotFound` answers 404 as an `application/problem+json` body; a returned `new NotFound(...)` would be plain JSON.

## Variations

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
