# Run work inside a tenant

Every unit of work in a multi-tenant app (a request, a job, a command) belongs to one tenant. `runInTenant` sets that tenant for an async function, and any code below it reads it with `requireTenant()`, with no tenant id passed down through parameters. Logs, spans, tenant models and per-tenant files all read the same scope.

## When to use

- Code reads or writes one tenant's data and must know which tenant, without a `tenantId` parameter on every function.
- An entry point of your own (a webhook, a message consumer, a script) receives a tenant name from outside and must run the rest of the work inside that tenant.
- A job must leave its tenant to touch two tenants (copy a price list), and the move must be explicit.

## What you need

- Packages: `@spinajs/tenancy`
- Tenants the registry knows. The default registry reads `tenancy.tenants` from the configuration; see [Tenant registries](../03-tenant-registries.md).

## Steps

1. List the tenants in the configuration.
2. At the entry point, turn the outside name (a host, an id, a slug) into a tenant record with `admitTenant`. It throws `TenantUnavailable` for an unknown or inactive tenant.
3. Run the work with `runInTenant(record.id, fn)`. `fn` must return a promise.
4. In the code below, call `requireTenant()` where one tenant is needed. It throws `TenantRequired` when no tenant is in scope.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { TenantRequired, TenantUnavailable, admitTenant, currentTenant, requireTenant, runInTenant } from '@spinajs/tenancy';

export class ShopConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      tenancy: {
        tenants: [
          { id: 'acme', name: 'Acme Inc', domains: ['shop.acme.example'] },
          { id: 'globex', name: 'Globex', state: 'suspended' },
        ],
      },
    };
  }
}

DI.register(ShopConfiguration).as(Configuration);

const counters = new Map<string, number>();

// Deep in the call stack: no tenant parameter.
async function nextOrderNumber(): Promise<string> {
  const tenant = requireTenant();
  const next = (counters.get(tenant.id) ?? 0) + 1;
  counters.set(tenant.id, next);
  return `${tenant.id.toUpperCase()}-${String(next).padStart(5, '0')}`;
}

async function placeOrder(items: string[]): Promise<string> {
  const number = await nextOrderNumber();
  console.log(`order ${number} with ${items.length} item(s) in tenant ${currentTenant()?.id}`);
  return number;
}

export async function onCheckoutWebhook(host: string, items: string[]): Promise<string | undefined> {
  try {
    const tenant = await admitTenant({ domain: host });
    return await runInTenant(tenant.id, () => placeOrder(items));
  } catch (err) {
    if (err instanceof TenantUnavailable) {
      console.warn(`checkout refused for ${host}: ${err.reason}`);
      return undefined;
    }
    throw err;
  }
}

export async function demo(): Promise<void> {
  await onCheckoutWebhook('shop.acme.example', ['mug']); // ACME-00001
  await onCheckoutWebhook('globex.example', ['pen']); // refused: unknown

  try {
    await nextOrderNumber();
  } catch (err) {
    if (err instanceof TenantRequired) console.log('no tenant in scope here');
  }
}
```

## How it works

- The scope lives in the request store the framework already shares (the DI-registered `AsyncLocalStorage`). `runInTenant` runs `fn` in a copy of the current store with the tenant written in, so everything `fn` awaits sees it, and the outer code never does.
- A scope has three states: no scope, one tenant, and the cross-tenant scope of `runAcrossTenants(reason, fn)`. `requireTenant()` throws in both the first and the last: "no tenant" never means "all tenants".
- `runInTenant` for the tenant already in scope just runs `fn`. From one tenant into another it throws `TenantSwitchDenied`; leave through `runAcrossTenants` first.
- `admitTenant` does not enter the tenant. It looks the proposal up in the registry, checks the state is `'active'` and, when you pass a principal, asks `TenantAccess` ([Control who may enter a tenant](03-control-who-may-enter.md)).
- `@spinajs/log` writes the tenant id on every log line (`*` across all tenants), and [`@spinajs/tenancy-tracing`](../../tenancy-tracing/README.md) puts it on every span.

Full detail: [Tenant scope](../01-tenant-scope.md) and [Tenant admission and access](../04-admission-and-access.md).

## Variations

- **HTTP requests.** Do not call `runInTenant` in controllers. Mount `TenantMiddleware` of [`@spinajs/tenancy-http`](../../tenancy-http/02-tenant-middleware.md): it finds the tenant from the host, a subdomain, a path parameter, a header, the principal or the session, admits it and sets the scope before your action runs.
- **Tenant rows in the database.** Declare a model with `@Tenant()` of [`@spinajs/tenancy-orm`](../../tenancy-orm/02-tenant-models.md): every query built from it is limited to the tenant in scope.
- **Touch two tenants.** Leave the tenant with a reason, then enter each one:

  ```ts sample
  import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

  declare function readPriceList(): Promise<string[]>;
  declare function writePriceList(list: string[]): Promise<void>;

  export async function copyPriceList(from: string, to: string): Promise<void> {
    await runAcrossTenants('copy price list', async () => {
      const list = await runInTenant(from, () => readPriceList());
      await runInTenant(to, () => writePriceList(list));
    });
  }
  ```

- **Refuse some changes of scope.** `onTenantScopeChange(guard)` registers a process-wide guard that sees `(from, to)` before every change and refuses it by throwing `TenantSwitchDenied`, for example a cross-tenant run whose reason is not on an approved list. See [Scope guards](../02-scope-guards-and-entry-points.md).
- **A store you own.** Middleware that builds the store a unit of work runs in writes the scope with `applyTenantScope(store, tenantScopeOf(record))` instead of wrapping it in `runInTenant`.

## Pitfalls

- **Entering a name you did not admit.** `runInTenant(String(req.headers['x-tenant']), fn)` enters any tenant a client names, suspended ones included. Admit every outside name first.
- **Treating "no tenant" as "all tenants".** `currentTenant() ? ordersOf(id) : allOrders()` reads every tenant when a scope is missing by mistake. Call `requireTenant()` and let it throw.
- **A sync callback.** Both runners take `() => Promise<T>`; write `async () => ...`.
- **Nested `runInTenant` for another tenant** throws `TenantSwitchDenied`. Use `runAcrossTenants` as the outer scope, or [`forEachTenant`](04-run-a-job-for-every-tenant.md).

## See also

- [Tenant scope](../01-tenant-scope.md)
- [Scope guards and entry-point glue](../02-scope-guards-and-entry-points.md)
- [Control who may enter a tenant](03-control-who-may-enter.md)
- [Carry the tenant into queue jobs and scheduled runs](05-carry-the-tenant-into-jobs.md)
