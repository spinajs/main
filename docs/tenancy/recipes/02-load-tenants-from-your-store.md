# Load tenants from your own database or service

A list of tenants in the configuration is fine for a fixed set. When tenants sign up, get suspended or change domains while the app runs, write a `TenantRegistry` over the store that holds them. The rest of tenancy (admission, `forEachTenant`, the HTTP middleware, the queue and scheduler hooks) reads it through one cache.

## When to use

- Tenants live in a control-plane service, a database table or another store you own.
- A suspended tenant must be refused within seconds, everywhere in the process.
- Tests need tenants added and changed in code.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/di`, `@spinajs/configuration`
- Config keys: `tenancy.registry` (the class name of the registry), `tenancy.registryCacheMs` (cache TTL, `0` to `60000`, default `5000`).

## Steps

1. Extend `TenantRegistry` and register the class with `@Injectable(TenantRegistry)`. It is then known by its class name.
2. Implement `get(id)`, `find({ slug, domain })` and `list({ states })`. Build every record with `tenantRecord(...)`: it fills the defaults (slug and name from the id, state `'active'`), lower-cases domains and freezes the record.
3. Set `tenancy.registry` to the class name, and import the module that registers it before the first tenancy call.
4. After a tenant changes in the store, call `tenantChanged(id)`: every registry cache the `TenantChangeBus` reaches forgets the tenant.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { TenantRegistry, admitTenant, tenantChanged, tenantRecord } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';

interface StoredTenant {
  id: string;
  name: string;
  state: TenantState;
  domains: string[];
  plan: 'free' | 'pro';
}

// Stands in for the database or the control-plane API.
const store = new Map<string, StoredTenant>([
  ['acme', { id: 'acme', name: 'Acme Inc', state: 'active', domains: ['shop.acme.example'], plan: 'pro' }],
  ['globex', { id: 'globex', name: 'Globex', state: 'active', domains: [], plan: 'free' }],
]);

const toRecord = (row: StoredTenant): TenantRecord =>
  tenantRecord({ id: row.id, name: row.name, state: row.state, domains: row.domains, settings: { plan: row.plan } });

@Injectable(TenantRegistry)
export class StoreTenantRegistry extends TenantRegistry {
  public async get(id: string): Promise<TenantRecord | undefined> {
    const row = store.get(id);
    return row ? toRecord(row) : undefined;
  }

  public async find(by: { slug?: string; domain?: string }): Promise<TenantRecord | undefined> {
    if (by.slug === undefined && by.domain === undefined) return undefined;
    const domain = by.domain?.toLowerCase();
    for (const row of store.values()) {
      const record = toRecord(row);
      if (by.slug !== undefined && record.slug !== by.slug) continue;
      if (domain !== undefined && !record.domains.includes(domain)) continue;
      return record;
    }
    return undefined;
  }

  public async *list(filter?: { states?: TenantState[] }): AsyncIterable<TenantRecord> {
    for (const row of store.values()) {
      if (filter?.states === undefined || filter.states.includes(row.state)) yield toRecord(row);
    }
  }
}

export class TenantsConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { tenancy: { registry: 'StoreTenantRegistry', registryCacheMs: 30_000 } };
  }
}

DI.register(TenantsConfiguration).as(Configuration);

export async function suspendTenant(id: string): Promise<void> {
  const row = store.get(id);
  if (!row) return;
  row.state = 'suspended';
  // Without this, admitTenant answers from the cache for up to registryCacheMs.
  await tenantChanged(id);
}

export async function demo(): Promise<void> {
  const acme = await admitTenant({ domain: 'Shop.Acme.Example' });
  console.log(acme.name, acme.settings.plan); // Acme Inc pro

  await suspendTenant('acme');
  await admitTenant('acme').catch((err: Error) => console.log(err.message)); // tenant "acme" is suspended
}
```

## How it works

- `tenantRegistry()` resolves the registry named by `tenancy.registry` once per container, on the first `tenantRegistry()`, `tenantAccess()`, `admitTenant()` or `forEachTenant()` call, and wraps it in a `CachedTenantRegistry`. `.inner` is your registry.
- The cache keeps `get` and `find` answers, misses included, for `tenancy.registryCacheMs`. It never caches `list`, so `forEachTenant` always reads the current list.
- `invalidate(id)` forgets that tenant, every slug or domain lookup that found it, and every remembered miss, so it also covers a tenant just created. `invalidate()` forgets everything. `tenantChanged(id)` calls it on every cache the `TenantChangeBus` reaches.
- A registry whose `cacheable` getter returns `false` is never cached. The shipped `ConfigTenantRegistry` and `MemoryTenantRegistry` answer from memory and return `false`.

Full detail: [Tenant registries](../03-tenant-registries.md).

## Variations

- **Tenants in a database table.** [`@spinajs/tenancy-orm`](../../tenancy-orm/01-tenant-table.md) ships `DbTenantRegistry` over a `tenants` table: set `tenancy.registry: 'DbTenantRegistry'`.
- **The whole list is at hand.** Extend `ListedTenantRegistry` and implement only `records()`; `get`, `find` and `list` come with it.

  ```ts sample
  import { Injectable } from '@spinajs/di';
  import { ListedTenantRegistry, TenantRegistry, tenantRecord } from '@spinajs/tenancy';
  import type { TenantRecord } from '@spinajs/tenancy';

  // TENANTS=acme,globex
  @Injectable(TenantRegistry)
  export class EnvTenantRegistry extends ListedTenantRegistry {
    private readonly listed: readonly TenantRecord[] = (process.env.TENANTS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== '')
      .map((id) => tenantRecord({ id }));

    protected records(): readonly TenantRecord[] {
      return this.listed;
    }
  }
  ```

- **Tests.** Set `tenancy.registry: 'MemoryTenantRegistry'`, then add and change tenants through the inner registry:

  ```ts sample
  import { MemoryTenantRegistry, tenantRegistry } from '@spinajs/tenancy';

  export async function seedTenants(): Promise<void> {
    const registry = (await tenantRegistry()).inner;
    if (!(registry instanceof MemoryTenantRegistry)) throw new Error('set tenancy.registry to MemoryTenantRegistry');
    registry.add({ id: 'acme', domains: ['shop.acme.example'] });
    registry.add({ id: 'globex', state: 'suspended' });
    registry.set('globex', { state: 'active' });
  }
  ```

- **Per-tenant data on the record.** `settings` is free-form and stored as given; `placement` (`{ kind: 'schema', schema }`) says where the tenant's data lives. Tenancy itself reads `settings` only at the paths listed for [configuration overrides](06-give-tenants-their-own-settings.md).

## Pitfalls

- **Forgetting `tenantChanged`.** A tenant suspended in the store stays admitted for up to `registryCacheMs`, and a new tenant stays unknown for as long. Call `tenantChanged(id)` from the code that changes tenants.
- **Changing `tenancy.registry` after the first call.** The name is read once per container. Set it in the configuration, not later in code.
- **Returning hand-built objects.** A record without `tenantRecord` can miss fields or keep upper-case domains, and a domain lookup then misses.
- **Setting a large TTL to save calls.** `registryCacheMs` above `60000` fails the boot: it bounds how long a process keeps admitting a tenant it was not told about.

## See also

- [Tenant registries](../03-tenant-registries.md)
- [Configuration](../06-configuration.md)
- [Control who may enter a tenant](03-control-who-may-enter.md)
- [Run a job for every tenant](04-run-a-job-for-every-tenant.md)
