# Scope services per tenant with child containers

A child container inherits everything from the root and can override any registration for one scope. Create one child per tenant, register the tenant's differences in it, and resolve the tenant's services from it. The rest of the app shares the root's instances.

## When to use

- Tenants differ in one or two services: invoice numbering, storage, a payment gateway.
- A scope needs its own instances: a per-tenant cache, per-tenant settings.
- A scope must be torn down as a unit: a tenant is removed, a job finishes.

## What you need

- Packages: `@spinajs/di`

## Steps

1. Keep one child container per tenant and reuse it. Create it with `DI.child()`.
2. Register the tenant's differences in its child before the first resolve there. A value (`asValue`) is a convenient way to give the scope its own data.
3. Mark per-scope state `@PerChildInstance()`, so every child builds its own instance.
4. Resolve the tenant's entry service from the tenant's child. Inside services, resolve through the injected `Container`, never through `DI.*`, which always uses the root.
5. Dispose the child when the tenant goes away.

```ts sample
import { Autoinject, Container, DI, IContainer, Injectable, PerChildInstance } from '@spinajs/di';

type Tenant = { id: string; invoicePrefix?: string };

abstract class InvoiceNumbering {
  public abstract next(seq: number): string;
}

@Injectable(InvoiceNumbering)
class YearlyNumbering extends InvoiceNumbering {
  public next(seq: number) {
    return `2026/${seq}`;
  }
}

class PrefixedNumbering extends InvoiceNumbering {
  @Autoinject(Container)
  protected Container: IContainer;

  public next(seq: number) {
    return `${this.Container.get<Tenant>('app.tenant')?.invoicePrefix}-${seq}`;
  }
}

@PerChildInstance()
class TenantCache {
  public readonly Entries = new Map<string, string>();
}

// Not registered anywhere: each tenant container builds its own, with its own dependencies.
class InvoiceService {
  @Autoinject()
  protected Numbering: InvoiceNumbering;

  @Autoinject()
  protected Cache: TenantCache;

  public issue(seq: number) {
    const number = this.Numbering.next(seq);
    this.Cache.Entries.set(number, 'issued');
    return number;
  }
}

const tenants = new Map<string, IContainer>();

function tenantContainer(tenant: Tenant): IContainer {
  let container = tenants.get(tenant.id);
  if (!container) {
    container = DI.child();
    container.register(tenant).asValue('app.tenant');
    if (tenant.invoicePrefix) {
      container.register(PrefixedNumbering).as(InvoiceNumbering);
    }
    tenants.set(tenant.id, container);
  }
  return container;
}

async function removeTenant(id: string) {
  await tenants.get(id)?.dispose();
  tenants.delete(id);
}

const acme = tenantContainer({ id: 'acme', invoicePrefix: 'ACME' }).resolve(InvoiceService);
const globex = tenantContainer({ id: 'globex' }).resolve(InvoiceService);

console.log(acme.issue(7), globex.issue(7));
console.log(tenants.get('acme')!.resolve(TenantCache).Entries.size, DI.resolve(InvoiceNumbering) instanceof YearlyNumbering);
// ACME-7 2026/7
// 1 true

void removeTenant('acme');
```

## How it works

```mermaid
flowchart LR
  Req[Request for tenant acme] --> Child[acme child container]
  Child -->|InvoiceNumbering registered here| Own[PrefixedNumbering, cached in the child]
  Child -->|TenantCache is PerChildInstance| Cache[TenantCache, cached in the child]
  Child -->|anything else| Root[Root container, shared instances]
```

- A key the child has not registered is looked up in the parent, up to the root.
- The **owner** of a key is the nearest container, starting at the resolving one, that registered it. A singleton is built and cached in its owner, with the owner's dependencies. A key registered nowhere (`InvoiceService` above) is owned by the container that resolves it.
- `@PerChildInstance()` instances are built in every container that resolves them.
- `@Autoinject(Container)` injects the container that builds the object, so `PrefixedNumbering` reads the acme child's `app.tenant` value.
- `child.dispose()` disposes the services cached in the child and leaves the root's instances alone.

See [Child containers](../05-child-containers.md#which-container-owns-an-instance) for the full owner table.

## Variations

- **Own every singleton.** `DI.child({ isolateSingletons: true })` builds and caches in the child every singleton resolved through it, also those the root registered, and never reuses the root's cached instances. Disposing the child disposes them.
- **Resolve on access.** `@LazyInject(TenantSettings)` resolves on every property read instead of once at construction, in the container that built the owner, so a tenant's override applies.
- **Lists across levels.** A child that adds a plugin to a list needs consumers to inject `Array.chainOf(Base)`; see [Build a plugin point](02-plugin-point.md#variations).
- **Pick the tenant's service from configuration.** `@AutoinjectNamedService` in `@spinajs/configuration` reads the name from the nearest container's configuration; see [Config-selected services](../../configuration/08-config-selected-services.md#different-gateway-per-tenant-container).

## Pitfalls

- **A root-registered singleton ignores the child's overrides.** Had `InvoiceService` been registered with `@Injectable()`, the root would own it and build it with the root's `YearlyNumbering`, for every tenant. Leave scoped entry services unregistered, mark them `@PerChildInstance()`, or use `isolateSingletons`.
- **`DI.resolve()` inside a service reads the root.** Inject `Container` and resolve through it.
- **Registering in a child after it resolved the key** does not change the instance it already cached.
- **A fresh `DI.child()` per call** is an empty override layer every time. Keep one child per scope.

## See also

- [Child containers](../05-child-containers.md)
- [Lifetimes](../04-lifetimes.md)
- [Values and value maps](../09-values-and-value-maps.md)
- [Replace dependencies in tests](07-replace-dependencies-in-tests.md)
