# Add open routes and cross-tenant routes for operators

Most routes run inside one tenant, but a few must not: a health check and a tenant picker have no tenant, and an operations dashboard reads every tenant. Declare each route's tenancy with a decorator, and guard the cross-tenant ones with a policy, because the declaration alone refuses only a session or token bound to one tenant and lets every other caller in.

## When to use

- Login, health or a tenant picker must answer without a tenant.
- Operations staff need a report over all tenants, or need to look into one tenant they are not a member of.
- You want every cross-tenant route to carry a reason a reviewer can read.

## What you need

- Packages: `@spinajs/tenancy-http`, `@spinajs/tenancy`, `@spinajs/http`, `@spinajs/exceptions`
- `TenantMiddleware` mounted on every route (`http.routes.middlewares: ['TenantMiddleware']`), so a route nobody declared requires a tenant.
- An authenticated principal in the request store, from `@spinajs/authn-http` or `@spinajs/authz-http`.

## Steps

1. Mark routes without a tenant `@NoTenant()`.
2. Mark cross-tenant routes `@AllTenants(reason)`. They run in the scope `{ kind: 'all', reason }`.
3. Guard every `@AllTenants` route with a policy that admits only operators.
4. Inside a cross-tenant route, visit tenants with `forEachTenant()`, or enter one with `admitTenant()` and `runInTenant()`.

```ts sample
import { Forbidden } from '@spinajs/exceptions';
import { BaseController, BasePath, BasePolicy, Get, Ok, Param, Policy } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { TenantUnavailable, admitTenant, currentTenant, forEachTenant, requireTenant, runInTenant } from '@spinajs/tenancy';
import { AllTenants, NoTenant, TenantRefused, principalOf } from '@spinajs/tenancy-http';

// Stands in for a tenant model: rows of every tenant in one table.
const PROJECTS = [
  { tenant: 'acme', name: 'Website' },
  { tenant: 'acme', name: 'Shop' },
  { tenant: 'globex', name: 'Billing' },
];

async function projectsOfCurrentTenant(): Promise<string[]> {
  const tenant = requireTenant().id;
  return PROJECTS.filter((p) => p.tenant === tenant).map((p) => p.name);
}

export class OperationsOnly extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(req: Request): Promise<void> {
    const principal = principalOf(req.storage);
    if (principal?.authenticated !== true || principal.attributes.team !== 'operations') {
      throw new Forbidden('operations staff only');
    }
  }
}

/** The app's config file. */
export default {
  http: { routes: { middlewares: ['TenantMiddleware'] } },
};

@BasePath('status')
export class StatusController extends BaseController {
  @NoTenant()
  @Get('health')
  public health() {
    return new Ok({ up: true, tenant: currentTenant()?.id ?? null });
  }
}

@BasePath('ops')
@Policy(OperationsOnly)
export class OperationsController extends BaseController {
  @AllTenants('operations project report')
  @Get('projects')
  public async report() {
    const counts: Record<string, number> = {};
    const run = await forEachTenant(
      async (tenant) => {
        counts[tenant.id] = (await projectsOfCurrentTenant()).length;
      },
      { concurrency: 4 },
    );
    return new Ok({ counts, failed: run.failed.map((f) => f.tenant) });
  }

  @AllTenants('operations look into one tenant')
  @Get('tenants/:id/projects')
  public async projectsOf(@Param() id: string) {
    try {
      const tenant = await admitTenant(id);
      return new Ok({ tenant: tenant.id, projects: await runInTenant(tenant.id, projectsOfCurrentTenant) });
    } catch (err) {
      // The answer TenantMiddleware gives for an unknown tenant, without telling which tenants exist.
      if (err instanceof TenantUnavailable) throw new TenantRefused(404, err);
      throw err;
    }
  }
}
```

`GET /ops/projects` answers `{ counts: { acme: 2, globex: 1 }, failed: [] }` to a member of the operations team and 403 to anyone else. `GET /ops/tenants/acme/projects` lists acme's projects; an unknown or suspended id answers 404.

## How it works

- Each decorator mounts `TenantMiddleware` with its own declaration: `'none'` deletes any tenant scope from the request store, `'all'` writes `{ kind: 'all', reason }`. Neither asks a resolver, so the host and headers do not matter on those routes.
- The declaration on the route wins over the controller's, and either wins over the global `http.routes.middlewares` entry.
- `TenantMiddleware` runs before the policy gate, so `OperationsOnly` runs with the scope already set, and a refused caller never reaches the action.
- `forEachTenant()` is allowed from the cross-tenant scope and runs the callback inside each active tenant. `runInTenant()` enters one tenant from it. `admitTenant(id)` without a principal checks only that the tenant exists and is active; the policy already decided who the caller is.
- The build records a string-literal reason of `@AllTenants` in the manifest's `tenancy` section, so cross-tenant routes can be listed and reviewed.

Detail: [Decorators](../02-tenant-middleware.md#decorators) and [Running across tenants](../../tenancy/05-running-across-tenants.md).

## Variations

- **Let operators enter tenants as members.** Instead of `/ops/tenants/:id/...`, keep the normal tenant routes and let a `TenantAccess` rule admit operations staff to every tenant. Their requests then run in one tenant, like a member's. See [Control who may enter a tenant](../../tenancy/recipes/03-control-who-may-enter.md).
- **Guard with authz.** With `@spinajs/authz-http`, put `@Access('<permission>')` on the operations controller in place of the hand-written policy: see [Protecting routes](../../authz-http/01-protecting-routes.md).
- **Tenants in other states.** `forEachTenant(fn, { states: ['suspended'] })` visits suspended tenants; `admitTenant` refuses them, so read one with `(await tenantRegistry()).get(id)` when operators must see it.
- **A tenant picker.** A `@NoTenant()` route that lists the tenants of the signed-in user, then sends the browser to the chosen tenant's host.

## Pitfalls

- **`@AllTenants` without a policy.** The declaration refuses only a session or token bound to one tenant: every other caller, anonymous ones included, runs in the cross-tenant scope. Guard every such route or controller.
- **Calling `requireTenant()` in a cross-tenant route.** It throws `TenantRequired`. Enter a tenant with `runInTenant()` first, or use `forEachTenant()`.
- **A blank reason.** `@AllTenants('')` throws `InvalidArgument` when the module loads. Write a reason a reviewer understands.
- **Forgetting `@NoTenant()` on the health check.** With the global mount, a probe without a tenant host gets 404.
- **A sign-in from another package.** With the global mount, the login of `@spinajs/authn-http` also gets 404 on a host without a tenant. Name its controller in `tenancy.http.optionalControllers`: see [Sign-in routes of other packages](../02-tenant-middleware.md#sign-in-routes-of-other-packages).
- **Signing operators in on a tenant's host.** `@AllTenants` refuses a session or token bound to one tenant, so an operator signed in on `acme.example.com` is refused there. Sign operators in on a host without a tenant (a `@NoTenant()` login), whose session is bound to none. `@NoTenant()` routes do not check the binding at all; the policy must decide.

## See also

- [`TenantMiddleware` and route declarations](../02-tenant-middleware.md)
- [Run a job for every tenant](../../tenancy/recipes/04-run-a-job-for-every-tenant.md)
- [Policies](../../http/13-policies.md)
- [Refuse callers who may not enter the tenant](04-refuse-callers-who-may-not-enter.md)
