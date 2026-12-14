# Confine a model's rows to the current tenant

All tenants share one `invoice` table, and no request may ever read or change another tenant's invoice. Declare the model with `@Tenant()`: every select, insert, update and delete built from it is then limited to the tenant scope it runs in, and a statement with no scope throws instead of reading every tenant.

## When to use

- Several customers (tenants) share one database and one set of tables.
- You want the tenant filter added by the framework, not remembered in every query.
- A model of another package must become tenant-scoped too.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/tenancy-orm`, `@spinajs/orm` and a driver; any ORM driver serves this mode
- A tenant scope around the work: an HTTP request resolved to a tenant, a job, or `runInTenant()`; see [Run work inside a tenant](../../tenancy/recipes/01-run-work-in-a-tenant.md)
- A `tenants` source: the configured list (`tenancy.tenants`) or the `tenants` table of `DbTenantRegistry` ([The tenant table](../01-tenant-table.md))

## Steps

1. Import `@spinajs/tenancy-orm` in the app entry, before the boot. The Orm installs the tenant middlewares and `.acrossTenants()` when it resolves, so a late import confines nothing.

2. Give the table a tenant column. `varchar(64) not null` holds every tenant id. Put the tenant column first in every unique index: a unique `number` alone would tell tenant `globex` that `acme` already has invoice `2026-001`.

```ts sample
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

@Migration('default')
export class CreateInvoices_2026_12_13_09_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('customer', (table) => {
      table.increments('Id');
      table.string('tenant_id', 64).notNull();
      table.string('name', 255).notNull();
    });

    await connection.schema().createTable('invoice', (table) => {
      table.increments('Id');
      table.string('tenant_id', 64).notNull();
      table.string('number', 32).notNull();
      table.string('status', 16).notNull();
      table.int('customer_id');
    });

    await connection.index().name('customer_tenant_idx').table('customer').columns(['tenant_id']);
    await connection.index().unique().name('invoice_tenant_number_uq').table('invoice').columns(['tenant_id', 'number']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('invoice').ifExists();
    await connection.schema().dropTable('customer').ifExists();
  }
}
```

3. Declare the models with `@Tenant()` and declare the tenant column on each. The package adds no column; a table without it is refused at the first statement.

4. Use the models inside a tenant scope as you would any model. The tenant column is filled on insert and added to every condition.

```ts sample
import { BelongsTo, Column, Connection, Index, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';
import { runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

@Connection('default')
@Model('customer')
@Index(['tenant_id'])
@Tenant()
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public name: string;
}

@Connection('default')
@Model('invoice')
@Index(['tenant_id', 'number'], { unique: true })
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public number: string;

  public status: string;

  public customer_id: number;

  @BelongsTo(Customer, 'customer_id', 'Id')
  public Customer: SingleRelation<Customer>;
}

export async function issueInvoice(tenant: string, customerId: number, number: string): Promise<Invoice> {
  return runInTenant(tenant, async () => {
    // the instance gets tenant_id = tenant before it is written; a customer of another tenant throws TenantMismatch
    return Invoice.create({ number, status: 'open', customer_id: customerId });
  });
}

export async function openInvoices(tenant: string): Promise<Invoice[]> {
  // WHERE ( status = ? ) AND tenant_id = ?; the joined customer gets the tenant condition in its ON
  return runInTenant(tenant, async () => await Invoice.where('status', 'open').populate('Customer'));
}

export async function voidInvoice(tenant: string, id: number): Promise<void> {
  // another tenant's invoice 7 is simply not matched
  await runInTenant(tenant, async () => {
    await Invoice.update({ status: 'void' }).where('Id', id);
  });
}
```

## How it works

1. `@Tenant()` writes the declaration on the model descriptor and records the class; a subclass of a tenant model is one too. The `TenantModels` service answers which models are tenant models.
2. `TenantScopeMiddleware`, a query middleware of `@spinajs/orm`, reads the tenant scope of `@spinajs/tenancy` for every select, insert, update, delete and truncate:
   - no scope: `TenantRequired`;
   - inside a tenant: an insert gets the tenant column on every row, and a row naming another tenant throws `TenantMismatch`; a select, update or delete gets `AND tenant_id = '<tenant>'` after its own conditions, which are grouped first, so an `orWhere` cannot leave the tenant.
3. `TenantInsertHook` sets the column on a model instance before it is written (`create()`, `save()`, `insert()`), so the instance holds its tenant afterwards.
4. `TenantJoinMiddleware` adds the tenant condition to the `ON` of every joined tenant table, so a to-one `populate()` whose key points into another tenant comes back empty.
5. A foreign key declared by `@BelongsTo` (or by a tenant model's `@HasMany`) to a tenant model is checked on insert and update: `customer_id` of another tenant's customer throws `TenantMismatch`.

Full rules, including sub-queries, recursive queries and statements without a model: [Tenant models](../02-tenant-models.md).

## Variations

- **Another column name.** `@Tenant({ column: 'org_id' })` for one model, `tenancy.orm.column` for every model that names none.
- **A model of a package you do not own.** Call `registerTenantModel(Model, options?)` before the boot; it does what the decorator does.

  ```ts
  import { registerTenantModel } from '@spinajs/tenancy-orm';
  import { Attachment } from 'some-package';

  registerTenantModel(Attachment);
  ```

- **A base class for every tenant model.** An abstract `@Tenant()` base without a table makes each subclass with its own `@Model()` a tenant model.
- **Database-enforced isolation on PostgreSQL.** `@Tenant({ rls: true })` adds row level security, which also covers raw SQL; see [Choose where each tenant's rows live](02-choose-where-tenant-rows-live.md).
- **Tooling and tests.** `DI.resolve(TenantModels)` answers `has(model)`, `of(model)` (table, column, isolation), and `all()`: one entry per tenant table. Compare `all()` with the tables of your schema to find a table you forgot to declare.

  ```ts sample
  import { DI } from '@spinajs/di';
  import { TenantModels } from '@spinajs/tenancy-orm';

  export function tenantTables(): string[] {
    return DI.resolve(TenantModels)
      .all()
      .map((entry) => `${entry.table} (${entry.isolation}, column ${entry.column})`);
  }
  ```

## Pitfalls

- **Declaring after the boot.** `@Tenant()` and `registerTenantModel()` throw `InvalidOperation` once the Orm is resolved. Declare tenant models at import time.
- **Raw SQL is not confined.** `sql` templates, `driver.execute('...')` and a `driver.execute(builder)` skip the middleware and read every tenant. Use the model or a builder, or turn on row level security.
- **A unique index without the tenant column.** An insert then fails because of another tenant's row, and the error tells the caller that the key exists elsewhere.
- **A view over a tenant table** is a shared table to the package: it returns every tenant's rows inside a tenant.
- **Upserts and truncate inside a tenant.** `onDuplicate()`, `orReplace()` and `truncate()` on a tenant model throw `NotSupported` inside a tenant.
- **A shared model on a tenant table.** A second model that maps `invoice` without `@Tenant()` is refused inside a tenant (`NotSupported`). Query the tenant model.
- **Building a query in one scope and awaiting it in another.** The condition is added when the statement runs; build and await it in the same scope.

## See also

- [Tenant models](../02-tenant-models.md)
- [Transactions](../04-transactions.md)
- [Run work inside a tenant](../../tenancy/recipes/01-run-work-in-a-tenant.md)
- [Query every tenant as an operator](04-query-every-tenant-as-an-operator.md)
