# Run a job for every tenant

Nightly billing, cleanup and reports touch every tenant, one at a time, each inside its own scope. `forEachTenant(fn, options)` lists the tenants, runs `fn` inside each one, keeps going when one fails, and returns a report of what failed.

## When to use

- A maintenance or billing job must run once per active tenant.
- One tenant's failure must not stop the others, and you need to know which ones failed.
- A job targets tenants in another state, such as purging tenants marked `deleting`.

## What you need

- Packages: `@spinajs/tenancy`
- A registry that can `list` tenants: the default reads `tenancy.tenants`; see [Load tenants from your own database or service](02-load-tenants-from-your-store.md).

## Steps

1. Write `fn(tenant)` as code that runs inside one tenant: it can call `requireTenant()`, use tenant models and tenant files.
2. Wrap the call in `runAcrossTenants(reason, ...)`, so guards and logs see why the job crosses tenants.
3. Call `forEachTenant(fn, { concurrency, states })`.
4. Read `report.failed` and log or retry each entry. Catch `TenantIterationAborted` for a registry that failed part-way.

```ts sample
import { TenantIterationAborted, forEachTenant, requireTenant, runAcrossTenants } from '@spinajs/tenancy';
import type { TenantRecord, TenantRunReport } from '@spinajs/tenancy';

async function closeBillingPeriod(tenant: TenantRecord): Promise<void> {
  // Same tenant as the record: forEachTenant entered it.
  const inScope = requireTenant();
  console.log(`closing the billing period of ${tenant.name} (${inScope.id})`);
}

function logReport(report: TenantRunReport): void {
  for (const failure of report.failed) {
    console.error(`billing failed for ${failure.tenant}`, failure.error);
  }
  console.log(`billing closed for ${report.succeeded} of ${report.total} tenants`);
}

export async function nightlyBilling(): Promise<TenantRunReport> {
  try {
    const report = await runAcrossTenants('nightly billing', () => forEachTenant(closeBillingPeriod, { concurrency: 4 }));
    logReport(report);
    return report;
  } catch (err) {
    if (err instanceof TenantIterationAborted) {
      // The tenants that ran before the registry failed.
      logReport(err.report);
    }
    throw err;
  }
}

export async function purgeDeletedTenants(): Promise<string[]> {
  const purged: string[] = [];
  const report = await runAcrossTenants('tenant purge', () =>
    forEachTenant(
      async (tenant) => {
        purged.push(tenant.id);
      },
      { states: ['deleting'] },
    ),
  );
  if (report.failed.length > 0) throw new Error(`purge failed for ${report.failed.map((f) => f.tenant).join(', ')}`);
  return purged;
}
```

## How it works

```mermaid
sequenceDiagram
  participant Job
  participant each as forEachTenant
  participant Registry as Tenant registry
  participant Scope as runInTenant
  Job->>each: forEachTenant(fn, options)
  each->>Registry: list({ states })
  loop each tenant, up to concurrency at once
    each->>Scope: runInTenant(tenant.id, () => fn(tenant))
    Scope-->>each: resolved, or recorded in failed
  end
  each-->>Job: total, succeeded, failed
```

- `forEachTenant` reads the registry of the root container and calls `list({ states })` once; `states` defaults to `['active']`. A tenant whose state is not in `states` is skipped even when the registry ignored the filter.
- Each tenant runs through `runInTenant`: its own store copy, an empty authz cache, the scope guards asked.
- A failure of `fn` (or of entering the tenant) is recorded as `{ tenant, error }`, and the other tenants go on.
- When the registry's iterator fails, no tenant starts after that, and the call rejects with `TenantIterationAborted`: `cause` is the registry's error, `report` covers the tenants that ran.
- Inside a single-tenant scope the call throws `TenantSwitchDenied`. No scope and the cross-tenant scope are both allowed.

Full detail: [Running across tenants](../05-running-across-tenants.md).

## Variations

- **From the command line.** With `@spinajs/tenancy` installed, every `spinajs` command takes `--tenant <id>` or `--all-tenants <reason>`, with nothing to import. A command run with `--all-tenants` is already in the cross-tenant scope, so it calls `forEachTenant` directly; with `--tenant acme` it runs inside acme. See [CLI commands in a tenant](../07-cli.md).

  ```text
  spinajs billing:close --all-tenants "nightly billing"
  spinajs billing:close --tenant acme
  ```

- **On a schedule.** Give a scheduled task one instance per tenant and import `@spinajs/tenancy/scheduler`: each run executes inside its instance's tenant, so no loop is needed. See [Carry the tenant into queue jobs and scheduled runs](05-carry-the-tenant-into-jobs.md).
- **One query across tenants instead of a loop.** For a report that reads every tenant's rows at once, `@spinajs/tenancy-orm` widens a single select with `.acrossTenants(reason)`; see [Across tenants](../../tenancy-orm/03-across-tenants.md).

## Pitfalls

- **A loop of `runInTenant` calls.** It stops at the first failure, and called from inside a tenant it throws `TenantSwitchDenied`. Use `forEachTenant`.
- **Ignoring the report.** `forEachTenant` resolves even when every tenant failed. Check `report.failed`.
- **High `concurrency` on shared resources.** Each tenant uses the same database pool and API quotas. Raise it only as far as they allow.
- **Expecting an access check.** `forEachTenant` does not call `admitTenant`: tenants in the given states are visited as whatever principal is ambient.
- **A tenant changed during the run.** The shipped registries take their snapshot when `list` is called, so a tenant suspended mid-run is still visited.

## See also

- [Running across tenants](../05-running-across-tenants.md)
- [CLI commands in a tenant](../07-cli.md)
- [Run work inside a tenant](01-run-work-in-a-tenant.md)
