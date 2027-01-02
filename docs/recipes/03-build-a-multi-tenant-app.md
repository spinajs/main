# Build a multi-tenant SaaS backbone

Serve many customers from one app and one database. Each request finds its tenant from the host name, every query on a tenant table is limited to that tenant without a `WHERE` in your code, tenants are created through one call, and each tenant can change a few settings of its own. Controllers and services do not pass a tenant id around.

## When to use

- You build a SaaS product where `acme.app.example.com` and `globex.app.example.com` are separate customers.
- Tenants share tables, and one forgotten `WHERE tenant_id = ?` must not leak another customer's rows.
- Tenants are created at run time (a sign-up flow, an admin console), not listed in a config file.

## What you need

- Packages: `@spinajs/tenancy`, `@spinajs/tenancy-http`, `@spinajs/tenancy-orm`, `@spinajs/configuration`, and the HTTP and ORM setup of [Build a REST API for one resource](01-build-a-rest-api.md).
- The `tenants` table: importing `@spinajs/tenancy-orm` registers its migration; run `npx spinajs migrate-up`.
- A wildcard DNS entry `*.app.example.com` pointing at the app, or a proxy that keeps the `Host` header.

## Steps

1. Configure where tenants come from and how a request names one. `TenantMiddleware` in `http.routes.middlewares` makes every route require a tenant unless it says otherwise.

```ts
// src/config/tenancy.ts
export default {
  http: {
    trustProxy: ['uniquelocal'],
    routes: { middlewares: ['TenantMiddleware'] },
  },
  tenancy: {
    registry: 'DbTenantRegistry',
    http: {
      // first a host of the tenant's own, then a subdomain of the app
      resolvers: ['domain', 'subdomain'],
      baseDomains: ['app.example.com'],
    },
    // the only paths a tenant may override
    config: { overridable: ['invoices.footer'] },
  },
  invoices: { footer: 'Thank you for your business.' },
};
```

2. Import the packages in the app entry, before the ORM and the controllers resolve:

```ts
import '@spinajs/tenancy-http';
import '@spinajs/tenancy-orm';
```

3. Mark the tables that belong to a tenant with `@Tenant()`. The tenant column is `tenant_id` unless `tenancy.orm.column` or the decorator's `column` names another; add it in the table's migration.

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Tenant } from '@spinajs/tenancy-orm';

@Connection('default')
@Model('invoices')
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public Number: string;

  public Customer: string;

  public Total: number;
}
```

4. Write controllers and services as if the app had one customer. Routes that must run without a tenant, such as sign-up or a health check, say so with `@NoTenant()`.

```ts sample
import { DI } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { BaseController, BasePath, Body, Created, Get, Ok, Param, Post, Public } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { requireTenant } from '@spinajs/tenancy';
import { NoTenant } from '@spinajs/tenancy-http';
import { Tenant, TenantLifecycle } from '@spinajs/tenancy-orm';
import { Schema } from '@spinajs/validation';

@Connection('default')
@Model('invoices')
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public tenant_id: string;

  public Number: string;

  public Customer: string;

  public Total: number;
}

export class InvoicePrinter {
  // inside a tenant: the tenant's value when it set one, else the shared one
  @Config('invoices.footer')
  protected Footer: string;

  public print(invoice: Invoice): string {
    return `${invoice.Number} for ${invoice.Customer}: ${invoice.Total}\n${this.Footer}`;
  }
}

/** GET https://acme.app.example.com/invoices: only Acme's rows, no tenant code here. */
@BasePath('invoices')
export class InvoicesController extends BaseController {
  @Get('/')
  public async list() {
    const invoices = await Invoice.where('Total', '>', 0).orderByDescending('Id');
    return new Ok(invoices.map((invoice) => invoice.dehydrate()));
  }

  @Get(':id/print')
  public async print(@Param() id: number) {
    const invoice = await Invoice.getOrFail(id);
    const printer = await DI.resolve(InvoicePrinter);
    return new Ok({ tenant: requireTenant().id, text: printer.print(invoice) });
  }
}

@Schema({
  type: 'object',
  properties: {
    id: { type: 'string', pattern: '^[a-z0-9_-]{1,64}$' },
    name: { type: 'string', minLength: 1, maxLength: 128 },
  },
  required: ['id', 'name'],
  additionalProperties: false,
})
export class SignUp {
  public id: string;
  public name: string;

  constructor(data: Partial<SignUp>) {
    Object.assign(this, data);
  }
}

/** POST https://app.example.com/signup: creates the tenant; its subdomain answers right away. */
@BasePath('signup')
@NoTenant()
export class SignUpController extends BaseController {
  @Post('/')
  @Public('anyone may open a new workspace')
  public async create(@Body() form: SignUp) {
    const lifecycle = await DI.resolve(TenantLifecycle);
    const tenant = await lifecycle.provision({ id: form.id, slug: form.id, name: form.name });
    return new Created({ id: tenant.id, url: `https://${tenant.slug}.app.example.com` });
  }
}
```

5. Let a tenant change its own settings. Only paths listed in `tenancy.config.overridable` are accepted:

```ts sample
import { DI } from '@spinajs/di';
import { requireTenant } from '@spinajs/tenancy';
import { TenantSettingsService } from '@spinajs/tenancy-orm';

/** Called from a tenant admin route: writes the footer of the tenant the request runs in. */
export async function changeInvoiceFooter(footer: string): Promise<void> {
  const settings = await DI.resolve(TenantSettingsService);
  await settings.set(requireTenant().id, 'invoices.footer', footer);
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant T as TenantMiddleware
  participant R as DbTenantRegistry
  participant A as InvoicesController
  participant M as TenantScopeMiddleware
  participant DB as Database
  C->>T: GET acme.app.example.com/invoices
  T->>R: find slug acme
  R-->>T: tenant record, state active
  T->>T: tenant scope acme in req.storage
  T->>A: list()
  A->>M: Invoice.where(Total > 0)
  M->>DB: ... AND tenant_id = 'acme'
  DB-->>C: Acme's rows only
```

- `TenantMiddleware` runs the resolver chain, admits the proposed tenant (it must exist and be `active`) and writes the tenant scope into the request store before the policies run. An unknown, suspended or missing tenant answers 404 with one body, so a client cannot probe which tenants exist. See [`TenantMiddleware` and route declarations](../tenancy-http/02-tenant-middleware.md).
- `TenantScopeMiddleware` of `@spinajs/tenancy-orm` sees every select, insert, update and delete of a `@Tenant()` model: it adds `AND tenant_id = '<tenant>'`, sets the column on inserts, and throws `TenantRequired` when no tenant is in scope. See [Tenant models](../tenancy-orm/02-tenant-models.md).
- `TenantLifecycle.provision()` writes the `tenants` row as `provisioning`, runs every registered `TenantSeeder` inside the new tenant, then makes it `active`. A failed step can be resumed by calling it again with the same input. See [Tenant lifecycle](../tenancy-orm/07-lifecycle.md).
- Inside a tenant, the configuration reads the tenant's branch over the shared values at the listed paths, so `@Config('invoices.footer')` answers per request. The configuration itself knows nothing about tenants: `@spinajs/tenancy` registers the branch. See [Configuration overrides per tenant](../tenancy/08-configuration-overrides.md).
- `@spinajs/log` writes the tenant id on every log line, so logs of one customer are easy to find.

## Variations

- **Work across tenants on purpose.** A report over every tenant says why: `Invoice.query().acrossTenants('monthly revenue report')`, or `@AllTenants('platform admin dashboard')` on a route. See [Across tenants](../tenancy-orm/03-across-tenants.md).
- **Jobs and schedules.** A queued job runs in the tenant that queued it, and a schedule can run once per tenant; see [Carry the tenant into queue jobs and scheduled runs](../tenancy/recipes/05-carry-the-tenant-into-jobs.md) and [Run a job for every tenant](../tenancy/recipes/04-run-a-job-for-every-tenant.md).
- **Who may enter a tenant.** With the `principal` resolver or `TenantAccess`, a signed-in user enters only tenants they belong to; see [Control who may enter a tenant](../tenancy/recipes/03-control-who-may-enter.md) and [Tenants in authz](../tenancy-orm/10-authz.md).
- **Stronger isolation.** On PostgreSQL, `@Tenant({ rls: true })` lets the database enforce the tenant with row level security, raw SQL included; `@Tenant({ isolation: 'schema' })` keeps a table per tenant schema. See [Row level security](../tenancy-orm/06-row-level-security.md) and [Schema mode](../tenancy-orm/05-schema-mode.md).
- **Files and caches per tenant.** See [Store each tenant's files apart](../tenancy/recipes/07-store-each-tenants-files-apart.md) and [`@spinajs/tenancy-cache`](../tenancy-cache/README.md).

## Pitfalls

- **Raw SQL is not confined.** `TenantScopeMiddleware` sees statements built from models. A hand-written `executeSql` reads every tenant; use row level security or keep raw SQL out of tenant tables.
- **Declare tenant models before the boot.** `@Tenant()` or `registerTenantModel()` after the `Orm` resolved throws `InvalidOperation`.
- **"No tenant" never means "all tenants".** Code that runs outside a request (a script, a job without a tenant) gets `TenantRequired` on a tenant model. Enter a tenant with `runInTenant`, or widen one statement with `acrossTenants(reason)`.
- **List only leaf paths.** `tenancy.config.overridable` paths under `db`, `authn`, `authz`, `fs` and the other closed roots fail the boot. Never list a secret or a security switch.
- **A sign-in from another package needs a tenant too.** With `TenantMiddleware` on every route, the login of `@spinajs/authn-http` answers 404 on `app.example.com`. Name its controllers in `tenancy.http.optionalControllers`; see [Sign-in routes of other packages](../tenancy-http/02-tenant-middleware.md#sign-in-routes-of-other-packages).
- **Set `baseDomains` first.** Without it the `domain` and `subdomain` resolvers propose nothing and every request is refused.

## See also

- [tenancy recipes](../tenancy/recipes/README.md)
- [`@spinajs/tenancy-http`](../tenancy-http/README.md)
- [`@spinajs/tenancy-orm`](../tenancy-orm/README.md)
- [Configuration branches](../configuration/11-configuration-branches.md)
