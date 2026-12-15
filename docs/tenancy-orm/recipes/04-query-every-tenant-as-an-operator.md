# Query every tenant as an operator

Support, billing and maintenance code sometimes needs the rows of every tenant: a list of overdue invoices across customers, a purge of voided drafts. Tenant models refuse to run without a tenant scope, so you widen a statement on purpose, with a reason: `.acrossTenants(reason)` for one statement, `runAcrossTenants(reason, fn)` for a block.

## When to use

- A report or a back-office screen reads one tenant table across all tenants.
- A cleanup updates or deletes rows of every tenant in one statement.
- A support tool writes a row for a tenant it names, from outside that tenant.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/tenancy-orm`
- Row-mode tenant models, as in [Confine a model's rows to the current tenant](01-confine-a-model-to-the-tenant.md)
- Your own check that the caller is an operator: `.acrossTenants()` checks no permission

## Steps

1. Widen one select, update or delete with `.acrossTenants(reason)`. It works with no scope and inside a tenant, and widens that statement only.
2. Wrap several statements, or an insert, in `runAcrossTenants(reason, fn)`. An insert there must name its tenant.
3. Mark a sub-query too when it should read every tenant: the mark on a statement does not reach its sub-queries.

```ts sample
import { Column, Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { runAcrossTenants } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

@Connection('default')
@Model('invoice')
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public number: string;

  public status: string;
}

export async function overdueByTenant(): Promise<Map<string, number>> {
  const overdue = await Invoice.where('status', 'overdue').acrossTenants('dunning report');

  const counts = new Map<string, number>();
  for (const invoice of overdue) counts.set(invoice.tenant_id, (counts.get(invoice.tenant_id) ?? 0) + 1);
  return counts;
}

export async function purgeVoidedInvoices(): Promise<void> {
  await Invoice.destroy().where('status', 'void').acrossTenants('purge of voided invoices');
}

export async function reopenInvoice(id: number): Promise<void> {
  // the tenant column itself can never be updated, in any scope
  await Invoice.update({ status: 'open' }).where('Id', id).acrossTenants('support ticket 4711');
}

export async function importInvoice(tenant: string, number: string): Promise<void> {
  await runAcrossTenants('invoice import from the old system', async () => {
    // no tenant scope fills the column here: the row names its tenant
    await Invoice.insert({ tenant_id: tenant, number, status: 'open' });
  });
}

export async function numbersUsedByAnotherTenant(): Promise<Invoice[]> {
  // the sub-query is marked as well, or it would read the current tenant only
  return await Invoice.query()
    .acrossTenants('duplicate invoice numbers')
    .whereIn('number', Invoice.query().select('number').acrossTenants('duplicate invoice numbers'));
}
```

## How it works

1. Importing `@spinajs/tenancy-orm` registers query extensions; the Orm adds `.acrossTenants()` to the select, update and delete builders when it resolves.
2. `.acrossTenants(reason)` refuses a blank reason (`InvalidArgument`) and a builder that is not on a tenant model (`InvalidOperation`), so it exists only where it means something. It writes the reason into `query.Context.tenancy`.
3. `TenantScopeMiddleware` runs the marked statement in the all-tenants scope `{ kind: 'all', reason }`: it adds no tenant condition, but still refuses an update that writes the tenant column.
4. `runAcrossTenants(reason, fn)` of `@spinajs/tenancy` sets that scope for everything inside `fn`. An insert there gets no tenant from the scope, so each row must carry a valid tenant id (`TenantRequired` otherwise), and a foreign key must point at a row of that row's tenant.

Full detail: [Across tenants](../03-across-tenants.md) and [Running across tenants](../../tenancy/05-running-across-tenants.md).

## Variations

- **Schema-mode models.** They have no all-tenants table: `.acrossTenants()` throws `InvalidOperation` on them, and inside `runAcrossTenants()` they throw `TenantRequired`. Visit the tenants one by one with `forEachTenant()`; see [Run a job for every tenant](../../tenancy/recipes/04-run-a-job-for-every-tenant.md).
- **Row level security.** On PostgreSQL with `rls`, the database is told the scope around the statement, not the statement's mark, so `.acrossTenants()` throws `InvalidOperation` there. Use `runAcrossTenants(reason, fn)`, and connect as the role named in `tenancy.orm.rlsBypassRole`; any other role reads no row in that scope.
- **From the command line.** A `spinajs` command run with `--all-tenants "<reason>"` already runs in the all-tenants scope; see [CLI commands in a tenant](../../tenancy/07-cli.md).
- **Orphans of a relation list.** In a `sync()` callback, `this.acrossTenants(reason)` widens the statement that removes orphans.

## Pitfalls

- **Widening a whole block when one statement needs it.** Everything inside `runAcrossTenants()` reads every tenant. Prefer `.acrossTenants()` on the one statement.
- **Expecting an access check.** The reason is required, but `.acrossTenants()` asks nobody who the caller is. `runAcrossTenants()` asks the scope guards registered with `onTenantScopeChange()` ([Scope guards](../../tenancy/02-scope-guards-and-entry-points.md)); otherwise guard the route or command that calls this code.
- **Reusing a confined query.** A query that ran inside a tenant keeps that tenant's condition in its clones; build the cross-tenant query fresh.
- **An upsert across tenants.** It never overwrites another tenant's row: a conflict with one throws `TenantMismatch`, and `orReplace()` is refused.
- **Transactions on a connection with tenant settings.** The first statement pins the transaction's scope: a widened statement after a tenant statement in the same transaction throws `TenantSwitchDenied` ([Transactions](../04-transactions.md)).
- **`.acrossTenants()` inside a `populate()` or join callback** throws `InvalidOperation`: call it on the query that runs.

## See also

- [Across tenants](../03-across-tenants.md)
- [Running across tenants](../../tenancy/05-running-across-tenants.md)
- [Run a job for every tenant](../../tenancy/recipes/04-run-a-job-for-every-tenant.md)
- [Confine a model's rows to the current tenant](01-confine-a-model-to-the-tenant.md)
