# Tenancy rules

The `TEN` rules of [`spinajs doctor`](doctor.md) find code that leaves the tenant scope, or that has none, in an app that uses `@spinajs/tenancy`, `@spinajs/tenancy-orm` and `@spinajs/tenancy-http`. An app without tenant models or tenancy declarations gets none of them. This page says what each rule reads and what it misses; the page of each code has the example and the fix.

> [!WARNING]
> No finding is not a proof that tenants are isolated. The rules judge what the build could read, see [What the rules do not see](#what-the-rules-do-not-see).

| Code | Severity | Finds | Reports |
| --- | --- | --- | --- |
| [TEN002](diagnostics/TEN002.md) | warning | Raw SQL on a tenant table without a tenant predicate | own packages |
| [TEN003](diagnostics/TEN003.md) | warning | A unique index without the tenant column | own packages |
| [TEN004](diagnostics/TEN004.md) | warning | A route, schedule or job that declares no tenancy | own packages |
| [TEN005](diagnostics/TEN005.md) | warning | An across-tenants call without a literal reason | own packages |
| [TEN006](diagnostics/TEN006.md) | error | A schema-mode model on a connection that cannot hold it | every package |
| [TEN007](diagnostics/TEN007.md) | error | `.acrossTenants()` on a schema-mode model | every package |
| [TEN008](diagnostics/TEN008.md) | warning | The across-tenants mark set by hand | every package |
| [TEN009](diagnostics/TEN009.md) | warning | `TenantMiddleware` mounted globally with options | the app's configuration |
| [TEN010](diagnostics/TEN010.md) | warning | An entry point without a scope that reaches a query on a tenant model | own packages |
| [TEN011](diagnostics/TEN011.md) | warning | A one-tenant entry point that reaches an across-tenants call | own packages |
| [TEN013](diagnostics/TEN013.md) | error | A schema-mode model that is an `@AccessResource` | every package |
| [TEN014](diagnostics/TEN014.md) | warning | `rls` on a connection without row level security | own packages, and any model that states `rls: true` |
| [TEN016](diagnostics/TEN016.md) | warning | `registerTenantModel()` with an argument that names no class; `spinajs build` prints it | the package being built |

"Own packages" are the app and the packages of [`spinajs.doctor.ownPackages`](doctor.md#own-packages).

## Where the settings come from

A model states `isolation`, `column` and `rls` in `@Tenant(options)` or `registerTenantModel(Model, options)`. What it leaves out comes from `tenancy.orm`:

1. With `--config`: the configuration the doctor booted with.
2. Without it: the values `spinajs build` recorded in `tenancyDefaults` of the manifest.
3. A key neither one states: `row`, `tenant_id` and no `rls`.

When the build ran with another configuration than the deployment, run `spinajs doctor --config --env <deployment>`.

## Silencing a finding

```ts
// spinajs-tenancy-ignore TEN003: invoice numbers are unique across all tenants by law
```

The comment goes on the reported line or the line above it, and the reason is required. TEN009 has no line, so no comment silences it. `TEN003` and `TEN014` report a model of another package at the app's `registerTenantModel()` call, so the comment goes above that call.

## Raw SQL: TEN002

The rule parses each `sql` template in the dialect of its connection, as the [SQL rules](10-sql-rules.md) do, and reads every statement in it: sub-selects, CTE bodies and union members too. It also reads `TRUNCATE`.

A tenant table is confined when a predicate on its tenant column is a top-level `AND` term. These count as well:

- `a.tenant_id = b.tenant_id` between two tenant tables, once one of them is confined;
- a comparison with a column of an outer query;
- the `ON` of a `LEFT JOIN`, for the table the join adds. The `ON` of a `RIGHT` or `FULL JOIN` confines nothing: put the predicate into the `WHERE`.

`-- spinajs-sql-ignore` does not silence TEN002; the tenancy comment does. SQL that is correct and still reported:

- a predicate outside a derived table: `SELECT * FROM (SELECT * FROM invoices) x WHERE x.tenant_id = ?`. Put it inside the derived table;
- a negated inequality: `NOT (tenant_id <> ?)`;
- a predicate in `HAVING`.

## Entry points: TEN004 and TEN009

TEN004 covers entry points that have a declaration to add: routes, schedules and jobs.

`TenantMiddleware` in `http.routes.middlewares`, mounted **without options**, covers every route that declares nothing. Mounted **with options**, the build records only `withOptions: true`, because options may hold secrets. Each such route then has no tenancy in the manifest, TEN004 and TEN010 report the app's own routes, and TEN009 reports the mount.

```ts
// Don't: TEN009, although 'required' is the default already
{ service: 'TenantMiddleware', options: [{ tenancy: 'required' }] }

// Do
{ service: 'TenantMiddleware' }
```

For any other option, mount it without options and put `@AllTenants(reason)` or `@NoTenant()` on the routes that need them. TEN009 names the tenancy the options declare only with `--config`.

## Schema mode: TEN006, TEN007 and TEN013

These report what fails at run time, in whichever package it is.

- **TEN006**: only PostgreSQL, and PGlite with `Options.Shared`, can hold a schema-mode model. `Options.Shared` is checked with `--config`. A connection whose dialect the doctor cannot resolve is not judged.
- **TEN007**: the rows of other tenants are in other schemas, so `.acrossTenants()` throws. Use `forEachTenant()`.
- **TEN013**: authz keeps one ancestor table for all tenants, keyed by type and id, while every tenant schema numbers its rows anew.

## Code paths: TEN010 and TEN011

At build time the pass behind [AUTHZ001](authz-flow.md) follows each entry point through the helpers and injected services of its package. It records in `tenancy.reaches` of the manifest:

- each query on a tenant model that runs in no tenant scope;
- each `.acrossTenants()` and `runAcrossTenants()`.

The doctor compares these with the tenancy of the entry point. A route covered by a global `TenantMiddleware` without options counts as requiring a tenant. A CLI command is not judged, because `--tenant` and `--all-tenants` choose its scope at each run.

Correct code is reported when a scope is opened by your own wrapper: with `withTenant(t, fn)` that calls `runInTenant(t, fn)`, or with `this.method.bind(this)`, the callback is judged in the scope of its caller. Call `runInTenant()` directly, or put the ignore comment at the query.

## Row level security: TEN014

`tenant:rls` writes row level security on PostgreSQL and PGlite only and refuses a table with `rls` elsewhere. Set `rls: false` on the model. Keep the finding with an ignore comment when the flag is there for its transaction rule: on another engine it still keeps a transaction in the scope of its first statement.

## What the rules do not see

**Tenant models.** The rules know a model by `@Tenant()`, by a tenant base class and by `registerTenantModel(Model, …)` with the class as first argument. A loop over classes gives [TEN016](diagnostics/TEN016.md). `models.forEach(registerTenantModel)` and a call through an alias give nothing at all: that model is unknown to every rule.

**Escapes.** `tenancy.escapes` of the manifest lists `.acrossTenants()` and `runAcrossTenants()` written as a direct call. A call through an alias, `.call()` or `q['acrossTenants']('x')` is not listed.

| Code | Not seen |
| --- | --- |
| TEN002 | SQL that does not pass through the `sql` tag, `sql.raw`, a raw fragment of a builder. A dynamic template (SQL010 lists it), one that does not parse (SQL001), an `INSERT` without a column list. A predicate that confines nothing, such as `tenant_id IN (SELECT id FROM tenants)`, is accepted. A CTE named like a tenant table hides that table in the whole template. A model whose `@Model` table name has a schema or quotes never matches. |
| TEN003 | A unique index a migration creates, index options held in a constant, a decorator imported under another name. |
| TEN004 | A declaration made by your own function that returns `TenantRoute()`, `NoTenant()` or `AllTenants()`, and your own subclass of `TenantMiddleware` in `@Middleware()`: the route is reported although it is covered. |
| TEN007 | `.acrossTenants()` on a builder passed in as a parameter. Models are matched by class name, so a row-mode model with the same class name is reported too. |
| TEN008 | A key built at run time, `Object.assign(query.Context, …)`, `Reflect.set`, `query.Context['tenancy']`, a replaced `Context` object. |
| TEN010, TEN011 | A call whose target the program does not determine and a call into another package. The manifest counts them in `authz.flow` (`opaqueCalls`, `externalCalls`, `unresolvedRoots`). A statement on a builder whose model is unknown and an instance write (`invoice.update()`). Models are matched by class name. |

A missed TEN010 is caught at run time, where the statement throws `TenantRequired`. A missed TEN011 is not: review `tenancy.escapes`, which does not depend on the flow pass.

## Best practices

- Name the tenant table in the model without schema or quotes; the schema belongs to the connection.
- Declare the tenancy on each route, or mount `TenantMiddleware` without options.
- Review the `tenancy.escapes` part of a manifest diff in every pull request.

## Related

- [Tenant models](../tenancy-orm/02-tenant-models.md) and [`@spinajs/tenancy-http`](../tenancy-http/README.md)
- [SQL rules](10-sql-rules.md)
- [spinajs doctor](doctor.md)
