# Diagnostic codes

Every code `spinajs doctor` and `spinajs build` can report, what it means and how to fix it.

Each diagnostic has a severity: `error`, `warning` or `info`. `spinajs doctor` exits with `1` when a diagnostic reaches the `--fail-on` severity (`error` by default; `--fail-on warning` fails on warnings too), otherwise with `0`. `spinajs build` prints its diagnostics and a count per severity. It exits with `1` when a diagnostic is an `error`, or a `warning` with `--fail-on-warning`; `CMP007` and `CLI002` also stop it before the manifest is kept. See [`spinajs doctor`](../doctor.md) and [the compiler](../README.md#diagnostics).

In the Output of each page, line numbers count from the first line after the sample's file-name comment.

Pages for the other prefixes (`AUTHZ`, `WF`, `SQL`, `CMP`, `CLI`, `TYP`) follow; until then their codes are listed in [doctor](../doctor.md#rules) and [the compiler](../README.md#diagnostics).

## DI: dependency injection

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [DI001](DI001.md) | error | `spinajs doctor` | An injected token nothing registers. |
| [DI002](DI002.md) | error / warning | `spinajs doctor` | A dependency cycle between services (warning when an `optional` or `@LazyInject` edge breaks it). |
| [DI003](DI003.md) | error / warning | `spinajs doctor` | An asynchronous service injected into a synchronous one, or `DI.resolve()` of an asynchronous service without `await`. |

## HTTP: routes and controllers

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [HTTP001](HTTP001.md) | error | `spinajs doctor` | Two routes with the same method and path, compared as Express does. |
| [HTTP002](HTTP002.md) | error | `spinajs doctor` | A route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or on its class. |
| [HTTP003](HTTP003.md) | warning | `spinajs doctor` | A route answering at a path with `//`. |
| [HTTP004](HTTP004.md) | warning | `spinajs doctor` | A route that an earlier parameterised route of the same controller and method shadows. |
| [HTTP005](HTTP005.md) | warning | `spinajs doctor` | A whole-body `@Body() x: T` or `@AsModel() x: T` where `T` has a property `x`. |
| [HTTP006](HTTP006.md) | warning | `spinajs doctor` | A route marked `@Public` that also has `@Access` or `@Policy` on it or on its class. |
| [HTTP007](HTTP007.md) | warning | `spinajs doctor`, `spinajs build` | A route that returns `Page<T>` or `CursorPage<T>` but has no page parameter. |

## CFG: configuration

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [CFG001](CFG001.md) | warning | `spinajs doctor` | A configuration path read in code whose module has no schema. |
| [CFG002](CFG002.md) | error | `spinajs doctor --config` | A `system.dirs.*` entry that does not exist. |
| [CFG003](CFG003.md) | info / warning | `spinajs doctor` | A registration whose config condition is unmet (`--config`), or one the compiler could not decide. |
| [CFG004](CFG004.md) | error | `spinajs doctor` | A name in `http.routes.middlewares` that no registered `RouteMiddleware` has. |
| [CFG010](CFG010.md) | warning | `spinajs build` | A configuration schema that is not a literal with `$id` and `$configurationModule`. |

## BLD: build

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [BLD001](BLD001.md) | error | `spinajs doctor` | A dependency fragment older than its build output, or missing. |

## ORM: models and queries

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [ORM001](ORM001.md) | warning | `spinajs doctor` | A model loaded by `@FromModel` that is not an `@AccessResource`. |
| [ORM101](ORM101.md) | warning; error with strict columns | `spinajs build` | A relation read inside a loop over rows that never populated it. |
| [ORM102](ORM102.md) | warning; error with strict columns | `spinajs build` | A query awaited inside a loop (N+1). |

## SCH: schemas

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [SCH001](SCH001.md) | warning / info | `spinajs build` | A type with no JSON Schema form, emitted as `{}`. |
| [SCH002](SCH002.md) | warning | `spinajs build` | A type nested deeper than 20 levels. |
| [SCH003](SCH003.md) | warning | `spinajs doctor` | An explicit `@Schema` that differs from the schema derived from its class. |
| [SCH004](SCH004.md) | warning | `spinajs build` | A Standard Schema (such as zod) whose JSON Schema the build cannot read. |
| [SCH005](SCH005.md) | warning | `spinajs build` | Two different types that derive to one schema `$id`. |
| [SCH006](SCH006.md) | warning | `spinajs build` | An explicit `@Schema` the build cannot fully evaluate. |

## SOCK: socket contracts

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [SOCK001](SOCK001.md) | error | `spinajs doctor` | A command or event of the bound contract with no handler, or a bound contract missing from the manifest. |
| [SOCK002](SOCK002.md) | warning | `spinajs doctor` | A handler payload that accepts less than the contract lets a client send. |
| [SOCK003](SOCK003.md) | warning | `spinajs doctor` | A handler result that breaks what the contract promises: a wider type, an unlisted enum value or union member, `null`, or a promised field dropped or made optional. |
| [SOCK004](SOCK004.md) | warning | `spinajs build` | A bound contract the build cannot resolve; the controller stays unbound. |
| [SOCK005](SOCK005.md) | error | `spinajs doctor` | Two `defineContract` declarations with one id. |
| [SOCK006](SOCK006.md) | warning | `spinajs doctor` | A `$data` pointer that names no property, or an optional one. |

## TEN: tenancy

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [TEN002](TEN002.md) | warning | `spinajs doctor` | An `sql` template on a row-mode tenant table with no predicate on its tenant column. |
| [TEN003](TEN003.md) | warning | `spinajs doctor` | A unique index of a row-mode tenant model without the tenant column. |
| [TEN004](TEN004.md) | warning | `spinajs doctor` | A route, schedule or job that declares no tenancy in an app with tenant models. |
| [TEN005](TEN005.md) | warning | `spinajs doctor` | An across-tenants call whose reason is not a string literal. |
| [TEN006](TEN006.md) | error | `spinajs doctor` | A schema-mode tenant model on a connection that is neither PostgreSQL nor PGlite. |
| [TEN007](TEN007.md) | error | `spinajs doctor` | `.acrossTenants()` on a schema-mode tenant model. |
| [TEN008](TEN008.md) | warning | `spinajs doctor` | The across-tenants mark of `@spinajs/tenancy-orm` used by hand. |
| [TEN009](TEN009.md) | warning | `spinajs doctor` | `TenantMiddleware` in `http.routes.middlewares` with options. |
| [TEN010](TEN010.md) | warning | `spinajs doctor` | An entry point with no tenant scope that reaches a query on a tenant model. |
| [TEN011](TEN011.md) | warning | `spinajs doctor` | A one-tenant entry point that reaches an across-tenants call. |
| [TEN013](TEN013.md) | error | `spinajs doctor` | A schema-mode tenant model that is an `@AccessResource`. |
| [TEN014](TEN014.md) | warning | `spinajs doctor` | A tenant model with `rls` on a connection that is neither PostgreSQL nor PGlite. |
| [TEN016](TEN016.md) | warning | `spinajs build` | A `registerTenantModel()` call whose first argument names no class. |
