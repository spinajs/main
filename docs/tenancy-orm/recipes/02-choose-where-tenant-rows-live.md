# Choose where each tenant's rows live

A tenant's rows can share a table with every other tenant, share it under PostgreSQL row level security, or live in a schema of the tenant's own. You choose per model with `@Tenant()`, and the queries you write stay the same in every mode.

## When to use

- You start a multi-tenant application and must decide how strongly tenants are kept apart.
- Raw SQL or a reporting tool reads tenant tables, and the application filter alone is not enough.
- A customer requires its data in its own schema, to back it up or restore it alone.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/tenancy-orm`, `@spinajs/orm` and a driver
- For row level security and schema mode: PostgreSQL (`@spinajs/orm-postgres`), or PGlite (`@spinajs/orm-pglite`) in tests; schema mode on PGlite needs `Options.Shared`
- Models declared as in [Confine a model's rows to the current tenant](01-confine-a-model-to-the-tenant.md)

## Steps

1. Pick the placement. Every mode confines model statements the same way; they differ in what else keeps tenants apart.

| Placement | Declare | Drivers | Raw SQL is confined | Cost |
| --- | --- | --- | --- | --- |
| Shared table | `@Tenant()` (default) | every ORM driver | no | a tenant column and an index on it |
| Shared table with row level security | `@Tenant({ rls: true })` | PostgreSQL, PGlite | yes, by the database | a generated migration, a database role without `BYPASSRLS`, a transaction per statement |
| Schema per tenant | `@Tenant({ isolation: 'schema' })` | PostgreSQL, PGlite with `Options.Shared` | no: the search path finds the tenant's tables, the database role reads every schema | a schema and its migrations per tenant, a connection pool per open tenant |

   There is no database-per-tenant placement: a tenant's `placement` is `{ kind: 'schema', schema }` only, and MySQL, MSSQL and SQLite cannot serve schema mode.

2. **Shared table.** Nothing more to do: this is the default (`tenancy.orm.isolation: 'row'`).

3. **Shared table with row level security.** Mark the models, generate the policies and apply them:

```ts sample
import { Column, Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Tenant } from '@spinajs/tenancy-orm';

@Connection('default')
@Model('invoice')
@Tenant({ rls: true })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  // text type: the policy compares it with a text setting
  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public total: number;
}
```

```sh
npx spinajs tenant:rls -o src/migrations --bypass-role app
npx spinajs migrate-up
```

```json
{ "tenancy": { "orm": { "rlsBypassRole": "app" } } }
```

   Inside `runInTenant(id)` every statement on that connection then tells PostgreSQL the tenant, and the restrictive policy hides every other tenant's rows, also from raw SQL. Connect as a role that is neither a superuser nor `BYPASSRLS`. Run `tenant:rls` again after adding a model with `rls`.

4. **Schema per tenant.** Import the PostgreSQL driver, declare the model in schema mode, and mark its migration `PerPlacement`, so `migrate-up` leaves it out of the shared schema:

```ts sample
import '@spinajs/orm-postgres';
import { BelongsTo, Connection, Migration, Model, ModelBase, OrmDriver, OrmMigration, Primary, SingleRelation } from '@spinajs/orm';
import { forEachTenant, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import type { TenantRunReport } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

// shared: one table in the base connection's schema
@Connection('default')
@Model('users')
export class User extends ModelBase<User> {
  @Primary()
  public Id: number;

  public email: string;
}

// one table in every tenant's schema, no tenant column
@Connection('default')
@Model('ledger_entry')
@Tenant({ isolation: 'schema' })
export class LedgerEntry extends ModelBase<LedgerEntry> {
  @Primary()
  public Id: number;

  public amount: number;

  public user_id: number;

  @BelongsTo(User, 'user_id', 'Id')
  public User: SingleRelation<User>;
}

@Migration('default', { PerPlacement: true })
export class CreateLedger_2026_12_13_10_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('ledger_entry', (table) => {
      table.increments('Id');
      table.int('amount').notNull();
      table.int('user_id').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('ledger_entry').ifExists();
  }
}

export async function book(tenant: string, userId: number, amount: number): Promise<LedgerEntry[]> {
  return runInTenant(tenant, async () => {
    // both statements run on the connection of the tenant's schema, in one transaction
    await LedgerEntry.transaction(async () => {
      await LedgerEntry.insert({ amount, user_id: userId });
    });
    return await LedgerEntry.where('user_id', userId).populate('User');
  });
}

export async function countEntries(): Promise<TenantRunReport> {
  // a schema-mode model has no all-tenants query: visit the tenants one by one
  return runAcrossTenants('ledger statistics', () =>
    forEachTenant(async (tenant) => {
      console.log(tenant.id, await LedgerEntry.count());
    }),
  );
}
```

   Give each tenant its schema in the tenant registry. With the configured list:

```json
{
  "tenancy": {
    "tenants": [
      { "id": "acme", "name": "Acme Ltd", "placement": { "kind": "schema", "schema": "t_acme" } },
      { "id": "globex", "name": "Globex", "placement": { "kind": "schema", "schema": "t_globex" } }
    ],
    "orm": { "maxOpenPlacements": 40, "pool": { "Max": 2 } }
  }
}
```

   The package creates no schema: create each schema and apply its migrations before the tenant's first statement, as in [Migrate every tenant's schema](03-migrate-every-tenant-schema.md).

## How it works

- **Row modes.** `TenantScopeMiddleware` adds the tenant condition to each statement ([Tenant models](../02-tenant-models.md)). With `rls`, `TenantSessionSettings` also sets `spina.tenant` in the statement's transaction, which the generated policy reads ([Row level security](../06-row-level-security.md)).
- **Schema mode.** `TenantConnectionRouter` is the Orm's connection router. Inside a tenant, a lookup of a connection that holds a schema-mode model answers `<connection>@<tenant>`, registered on first use with the tenant's schema first in its search path and the shared schemas after it. So `LedgerEntry` finds the tenant's table, and `User` the shared one.
- The router asks the base connection's ORM driver for the database part: `schemas()`, `optionsForSchemas()`, and its schema builder's `schemaExists()` and `tablesIn()`. A driver that cannot answer refuses schema mode with `NotSupported` (`TEN006`).
- The tenant connection checks that the schema exists and holds every schema-mode table before it opens. An idle one closes its pool after `tenancy.orm.idleCloseMs`, and at most `tenancy.orm.maxOpenPlacements` stay registered.

Full detail: [Schema mode](../05-schema-mode.md).

## Variations

- **Mix modes.** Each model chooses: shared reference tables without `@Tenant()`, most tenant tables in row mode, the large ones in schema mode. `tenancy.orm.isolation: 'schema'` makes schema mode the default of `@Tenant()`; a model can still say `'row'`.
- **Tenants from the database.** `DbTenantRegistry` reads `placement` from the `tenants` table ([The tenant table](../01-tenant-table.md)). `TenantLifecycle.provision()` refuses a `placement` in this version, so a schema tenant is written there by your own provisioning code.
- **Size the pools.** Keep `processes x (maxOpenPlacements x pool.Max + base pools) < max_connections`. With the defaults (200 x 2) one process can hold 400 sockets, more than a default PostgreSQL server allows.

## Pitfalls

- **Expecting schema mode to stop raw SQL.** Every tenant connection logs in with the base connection's role: `"t_globex".ledger_entry` in raw SQL reads another tenant from inside `acme`. Keep schema names out of request input.
- **A `PerPlacement` table also in the shared schema.** Reading the columns then throws `InvalidOperation` naming `PerPlacement`; an unmarked migration created it there.
- **A tenant without `placement`.** Every statement on that connection inside the tenant throws `InvalidOperation`, also for a shared model.
- **A transaction opened outside the tenant.** A transaction on the base connection does not cover the tenant connection; open it inside `runInTenant()` (`Model.transaction()`).
- **`rls: true` on a schema-mode model** throws `InvalidArgument`: its table holds one tenant already.
- **Raw SQL in a later migration under row level security.** With no tenant scope it reads no row and updates nothing, without an error. Run it inside `runAcrossTenants()` as the bypass role.

## See also

- [Schema mode](../05-schema-mode.md)
- [Row level security](../06-row-level-security.md)
- [Tenant models](../02-tenant-models.md)
- [Migrate every tenant's schema](03-migrate-every-tenant-schema.md)
