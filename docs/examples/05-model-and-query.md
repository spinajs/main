# Model and query

A model class mapped to a table, the migration that creates the table, a SQLite connection and a typed query. Packages: `@spinajs/orm`, `@spinajs/orm-sqlite`, `@spinajs/orm-cli` (migrations).

## The code

```ts sample title="src/models/invoice.ts"
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('main')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public Number: string;

  public Status: string;

  public Amount: number;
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
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('invoices').ifExists();
  }
}
```

```ts sample title="src/config/db.ts"
export default {
  db: {
    DefaultConnection: 'main',
    Connections: [{ Name: 'main', Driver: 'orm-driver-sqlite', Filename: './data/app.sqlite' }],
  },
};
```

The query, and an entry that boots the ORM and runs it:

```ts sample title="src/invoices.ts"
import { Invoice } from './models/invoice.js';

export async function unpaidInvoices(): Promise<Invoice[]> {
  return await Invoice.where('Status', 'unpaid').take(50);
}
```

```ts sample title="src/index.ts"
import '@spinajs/orm-sqlite';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { unpaidInvoices } from './invoices.js';

await DI.resolve(Configuration);
await DI.resolve(Orm);

for (const invoice of await unpaidInvoices()) {
  console.log(invoice.Number, invoice.Amount);
}
```

Create the table once with `npx spinajs migrate-up`, then start the app.

## What happens

1. Importing `@spinajs/orm-sqlite` registers `SqliteOrmDriver` under `orm-driver-sqlite`, the `Driver` the connection names. SQLite creates the file but not its directory, so create `data/` first.
2. `@Model('invoices')` registered `Invoice` when `invoices.ts` imported it. `DI.resolve(Orm)` opens every connection in `db.Connections`, checks that no migration is pending, then reads the table of each registered model. A pending migration fails the boot with the command to run: the app never migrates on its own.
3. `npx spinajs migrate-up` applies `CreateInvoices_2026_12_01_09_00_00` on `main` and records it in the tracking table. The timestamp in the class name orders migrations.
4. `Invoice.where('Status', 'unpaid')` starts a select builder on the model's connection; `take(50)` adds the limit. Awaiting the builder runs the query and returns `Invoice` instances.

## Next

- [`@spinajs/orm`](../orm/README.md): models, relations, the query builder, transactions and migrations.
- [SQLite connection and driver](../orm-sqlite/01-connection.md): file, read pool and errors.
- [Protect a route](06-protect-a-route.md): serve invoices to the caller allowed to read them.
