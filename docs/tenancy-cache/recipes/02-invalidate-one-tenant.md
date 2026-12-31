# Invalidate one tenant's cached values

`@spinajs/tenancy-cache` puts the tenant into keys, not into tags. Invalidating `any:tenant_setting` after acme changes its settings also drops globex's entries. Give the values a tag that holds the tenant id, and invalidate that tag: only that tenant's entries are recomputed.

## When to use

- A tenant changes its own settings, and the other tenants' cached values must stay warm.
- An operator, a script or a webhook must drop one tenant's values from outside that tenant's scope.
- A suspended or deleted tenant's entries must leave the store before their `ttl` ends.

## What you need

- Packages: `@spinajs/tenancy-cache`, `@spinajs/cache`, `@spinajs/tenancy`
- Per-tenant keys set up as in [Cache per tenant with one import](01-cache-per-tenant.md).
- Tags and `invalidate` as in [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md).

## Steps

1. Build the tag in one helper that takes the tenant id: `` `tenant_setting@${tenantId}` ``.
2. Tag every value built from that tenant's data with it. Read the id with `requireTenant()`: it throws when the code runs without one tenant.
3. After a write commits, call `cache().invalidate([tag])`. `invalidate` reads no scope, so it works inside the tenant, without a scope and across all tenants.
4. To drop one key of one tenant, call `cache().delete(key)` inside that tenant's scope.

```ts sample
import '@spinajs/tenancy-cache';
import { cache } from '@spinajs/cache';
import { requireTenant, runInTenant } from '@spinajs/tenancy';

interface BillingSettings {
  currency: string;
  vatRate: number;
}

const settingsTable = new Map<string, BillingSettings>([
  ['acme', { currency: 'EUR', vatRate: 0.23 }],
  ['globex', { currency: 'USD', vatRate: 0 }],
]);

const settingsTag = (tenantId: string): string => `tenant_setting@${tenantId}`;

export function billingSettings(): Promise<BillingSettings | undefined> {
  const tenant = requireTenant();
  return cache().wrap('settings:billing', { ttl: '1h', tags: [settingsTag(tenant.id)] }, async () => settingsTable.get(tenant.id));
}

export function invoiceFooter(): Promise<string> {
  const tenant = requireTenant();
  return cache().wrap('invoice:footer', { ttl: '1h', tags: [settingsTag(tenant.id)] }, async () => {
    const settings = settingsTable.get(tenant.id);
    return settings ? `Prices in ${settings.currency}, VAT ${settings.vatRate * 100}%` : '';
  });
}

// Runs in the tenant, for example in the action of a tenant route: drops acme's two values, keeps globex's.
export async function updateBillingSettings(settings: BillingSettings): Promise<void> {
  const tenant = requireTenant();
  settingsTable.set(tenant.id, settings);
  await cache().invalidate([settingsTag(tenant.id)]);
}

// Runs with no tenant scope, for example from an operator route or after a tenant is suspended.
export async function dropTenantSettings(tenantId: string): Promise<void> {
  await cache().invalidate([settingsTag(tenantId)]);
}

export function forgetInvoiceFooter(tenantId: string): Promise<void> {
  return runInTenant(tenantId, () => cache().delete('invoice:footer'));
}
```

## How it works

```mermaid
sequenceDiagram
  participant Acme as acme request
  participant Cache
  participant Globex as globex request
  Acme->>Cache: wrap('settings:billing') tagged tenant_setting@acme
  Globex->>Cache: wrap('settings:billing') tagged tenant_setting@globex
  Acme->>Cache: invalidate(tenant_setting@acme)
  Acme->>Cache: next wrap misses and computes again
  Globex->>Cache: next wrap hits, its tag did not move
```

- The tag is the one place the tenant id appears by hand. The key stays tenant-free: `TenantCacheScope` adds `tenant:acme` to it.
- `invalidate(tags)` moves the tags' versions in every cache of this process and tells the other processes over the message bus. Every entry stored under an old version is a miss on its next read.
- `delete(key)` builds the store key from the current scope. Inside acme it removes acme's entry only; without a scope it removes the entry of the shared space; under `runAcrossTenants` it removes nothing.

See [Tags and versions](../../cache/README.md#tags-and-versions) and [Important behaviour](../README.md#important-behaviour).

## Variations

- **Several tags on one value.** Put the tenant tag next to table tags: `tags: [settingsTag(tenant.id), anyTag('billing_plan')]`. A plan change made by an operator drops the values of every tenant through `anyTag`; a tenant's own change drops only its values.
- **Drop every value of a tenant.** Add one tag such as `` `tenant@${tenantId}` `` to every value you cache in a tenant, and invalidate it when the tenant is suspended or deleted. Without it, a refused tenant's entries stay until their `ttl` ends; no request of that tenant reads them. With the tag `tenantChangeTag(tenantId)` of `@spinajs/tenancy-cache` you need no call: [every announced change of the tenant](../README.md#tenant-changes-on-every-process) drops the value, a change of its settings included.

## Pitfalls

- **Invalidating a table tag for a one-tenant change.** `anyTag('invoice')` after one tenant's write costs every tenant a miss. It never hands a tenant another tenant's value, but every tenant computes the value again on its next read.
- **`delete` from the wrong scope.** `cache().delete('invoice:footer')` in an operator route without a scope does not touch acme's entry. Enter the tenant with `runInTenant`, or use a tag.
- **`delete` on several processes.** It reaches only this cache's store: the memory stores of other processes and worker threads keep their copies. An invalidation reaches them through a message transport that crosses processes or threads (the default stays in this process); see [Invalidate cached values across worker threads](../../cache/recipes/05-invalidate-across-worker-threads.md).
- **Invalidating before the commit.** A reader between the bump and the commit stores the old value under the new version. Invalidate after the write commits.
- **Two spellings of the tag.** `tenant_setting@acme` and `tenant-setting@acme` are two tags. Build the tag in one helper, as `settingsTag` above.

## See also

- [Cache per tenant with one import](01-cache-per-tenant.md)
- [Invalidate cached values when data changes](../../cache/recipes/02-invalidate-on-change.md)
- [Run a job for every tenant](../../tenancy/recipes/04-run-a-job-for-every-tenant.md)
