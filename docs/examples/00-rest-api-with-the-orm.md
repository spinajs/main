# A REST API with validation and the ORM

An invoices API: a model and its migration, an input type, a controller, the entry and the configuration. Request arguments are validated from their TypeScript types; rows are stored in SQLite.

Uses: [`di`](../di/README.md), [`configuration`](../configuration/README.md), [`http`](../http/README.md), [`validation`](../validation/README.md), [`orm`](../orm/README.md), [`orm-sqlite`](../orm-sqlite/README.md), [`orm-http`](../orm-http/README.md).

## Run it

```sh
npm install @spinajs/di @spinajs/configuration @spinajs/fs @spinajs/log @spinajs/http @spinajs/orm @spinajs/orm-sqlite @spinajs/orm-http @spinajs/orm-cli luxon
npm install --save-dev @spinajs/cli @spinajs/compiler typescript

npx tsc
npx spinajs build
mkdir -p data
npx spinajs migrate-up
SPINAJS_MANIFEST_MODE=require node lib/index.js
```

`spinajs build` writes `app.manifest.json`, which holds the schemas the arguments are validated against; run it again after you change a model, a DTO or a route. The config says `prefer` because `spinajs build` reads it and cannot run under `require` before a manifest exists; the start command switches to `require`. The `package.json` of the app needs `"type": "module"` and a `version`, and `tsconfig.json` compiles `src` to `lib` with the decorator options of [`@spinajs/di`](../di/README.md#install).

## What you build

| Route | Answer |
| --- | --- |
| `GET /invoices?status=unpaid` | 200 with up to 50 invoices of that status, newest first |
| `GET /invoices/:id` | 200 with the invoice, or 404 `application/problem+json` |
| `POST /invoices` | 201 with the stored invoice, or 400 `application/problem+json` when the body does not match `CreateInvoice` |

## Steps

1. The model and the migration that creates its table. `@CreatedAt()` stamps new rows with a luxon `DateTime`.

   ```ts sample title="src/models/invoice.ts"
   import { Connection, CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
   import { DateTime } from 'luxon';

   @Connection('main')
   @Model('invoices')
   export class Invoice extends ModelBase<Invoice> {
     @Primary()
     public Id: number;

     public Number: string;

     public Status: string;

     public Amount: number;

     @CreatedAt()
     public CreatedAt: DateTime;
   }
   ```

   ```ts sample title="src/migrations/CreateInvoices_2026_12_01_09_00_00.ts"
   import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

   @Migration('main')
   export class CreateInvoices_2026_12_01_09_00_00 extends OrmMigration {
     public async up(connection: OrmDriver): Promise<void> {
       await connection.schema().createTable('invoices', (table) => {
         table.increments('Id');
         table.string('Number', 32).notNull().unique();
         table.string('Status', 16).notNull();
         table.decimal('Amount', 10, 2).notNull();
         table.dateTime('CreatedAt').notNull();
       });
     }

     public async down(connection: OrmDriver): Promise<void> {
       await connection.schema().dropTable('invoices').ifExists();
     }
   }
   ```

2. The input of `POST /invoices`. The JSDoc tags become `pattern` and `minimum` in the derived schema.

   ```ts sample title="src/dto/create-invoice.ts"
   export class CreateInvoice {
     /** @pattern ^INV-[0-9]{6}$ */
     public number: string;

     /** @minimum 0.01 */
     public amount: number;

     constructor(data: Partial<CreateInvoice>) {
       Object.assign(this, data);
     }
   }
   ```

3. The controller and the entry that boots the app. `getOrFail` throws `OrmNotFoundException` for a missing row; importing `@spinajs/orm-http` maps that error to a 404.

   > [!IMPORTANT]
   > Resolve `Orm` after `Controllers`. Loading the controller imports the model, and the ORM gives the static API (`Invoice.where`, `Invoice.create`, …) only to models imported before it resolves. Resolved the other way round, every query answers 500 `Not implemented`.

   ```ts sample title="src/controllers/invoices.ts"
   import { BaseController, BasePath, Body, Created, Get, Ok, Param, Post, Public, Query } from '@spinajs/http';
   import { CreateInvoice } from '../dto/create-invoice.js';
   import { Invoice } from '../models/invoice.js';

   @BasePath('invoices')
   @Public('example API without sign-in')
   export class InvoicesController extends BaseController {
     @Get('/')
     public async list(@Query() status?: string) {
       return new Ok(await Invoice.where('Status', status ?? 'unpaid').orderByDescending('CreatedAt').take(50));
     }

     @Get(':id')
     public async get(@Param() id: number) {
       return new Ok(await Invoice.getOrFail(id));
     }

     @Post('/')
     public async create(@Body() input: CreateInvoice) {
       const invoice = await Invoice.create({ Number: input.number, Amount: input.amount, Status: 'unpaid' });
       return new Created(invoice);
     }
   }
   ```

   ```ts sample title="src/index.ts"
   import '@spinajs/log';
   import '@spinajs/orm-http';
   import { Configuration } from '@spinajs/configuration';
   import { Bootstrapper, DI } from '@spinajs/di';
   import { fsService } from '@spinajs/fs';
   import { Controllers, HttpServer } from '@spinajs/http';
   import { Orm } from '@spinajs/orm';

   for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
     await bootstrapper.bootstrap();
   }
   await DI.resolve(Configuration);
   await DI.resolve(fsService);
   await DI.resolve(Controllers);
   await DI.resolve(Orm);
   await (await DI.resolve(HttpServer)).start();
   ```

4. The configuration, and the project it completes. The config file imports the SQLite driver because `spinajs migrate-up` loads the configuration but not `src/index.ts`.

   ```ts sample title="src/config/app.ts"
   import '@spinajs/orm-sqlite';
   import { tmpdir } from 'node:os';
   import { join } from 'node:path';

   export default {
     system: {
       dirs: { controllers: [join(process.cwd(), 'lib', 'controllers')] },
       manifest: { mode: 'prefer' },
     },
     http: { port: 3000 },
     db: {
       DefaultConnection: 'main',
       Connections: [{ Name: 'main', Driver: 'orm-driver-sqlite', Filename: './data/app.sqlite' }],
     },
     fs: {
       defaultProvider: 'fs-temp',
       providers: [{ service: 'fsNative', name: 'fs-temp', basePath: tmpdir() }],
     },
     logger: {
       targets: [{ name: 'Console', type: 'ConsoleTarget' }],
       rules: [{ name: '*', level: 'info', target: 'Console' }],
     },
   };
   ```

   ```tree
   invoices-api/
     src/
       config/
         app.ts
       controllers/
         invoices.ts  # routes
       dto/
         create-invoice.ts  # input type of POST /invoices
       migrations/
         CreateInvoices_2026_12_01_09_00_00.ts
       models/
         invoice.ts
       index.ts  # boots the app
     data/  # create it first; SQLite creates the file, not the folder
     app.manifest.json  # written by spinajs build
     package.json
     tsconfig.json
   ```

5. Try it.

   ```sh
   curl -X POST http://localhost:3000/invoices -H 'content-type: application/json' -d '{"number":"INV-000001","amount":120.5}'
   ```

   ```json
   { "Id": 1, "Number": "INV-000001", "Status": "unpaid", "Amount": 120.5, "CreatedAt": "2026-12-09T15:38:18.259Z" }
   ```

   The answer is `201 Created`. `GET /invoices?status=unpaid` answers 200 with `[ … ]` holding the same row, and `GET /invoices/1` with the row itself. A missing id:

   ```sh
   curl http://localhost:3000/invoices/99
   ```

   ```json
   {
     "type": "about:blank",
     "title": "Orm Not Found Exception",
     "status": 404,
     "detail": "Database entry not found for the given query.",
     "instance": "/invoices/:id"
   }
   ```

   A body that breaks the schema never reaches the action. Every failed rule is listed:

   ```sh
   curl -X POST http://localhost:3000/invoices -H 'content-type: application/json' -d '{"number":"7","amount":0}'
   ```

   ```json
   {
     "type": "about:blank",
     "title": "Validation Failed",
     "status": 400,
     "detail": "validation error",
     "instance": "/invoices",
     "errors": [
       {
         "instancePath": "/number",
         "schemaPath": "#/properties/number/pattern",
         "keyword": "pattern",
         "params": { "pattern": "^INV-[0-9]{6}$" },
         "in": "body"
       },
       {
         "instancePath": "/amount",
         "schemaPath": "#/properties/amount/minimum",
         "keyword": "minimum",
         "params": { "comparison": ">=", "limit": 0.01 },
         "in": "body"
       }
     ]
   }
   ```

## Where it fits

The request path through these files (server middlewares, route, arguments, action, answer) is the one in [A request, end to end](README.md#a-request-end-to-end).

## Next

- [Protect a route](06-protect-a-route.md): replace `@Public` with `@Access`.
- [Queue job](07-queue-job.md): generate the invoice PDF in the background.
- [Testing an app](12-testing-an-app.md): call these routes from a mocha suite.
