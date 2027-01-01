# Diagnostic codes

Every code `spinajs doctor` and `spinajs build` can report, what it means and how to fix it.

Codes marked **doctor** come from `spinajs doctor`, which reads `app.manifest.json`. Codes marked **build** come from `spinajs build`. Run `spinajs doctor --fail-on warning` to fail a CI run on warnings too.

## DI · Dependency injection

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [DI001](DI001.md) | error | `spinajs doctor` | An injected token nothing registers. |
| [DI002](DI002.md) | error / warning | `spinajs doctor` | A dependency cycle between services (warning when an `optional` or `@LazyInject` edge breaks it). |
| [DI003](DI003.md) | error / warning | `spinajs doctor` | An asynchronous service injected into a synchronous one, or `DI.resolve()` of an asynchronous service without `await`. |

## HTTP · Routes

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [HTTP001](HTTP001.md) | error | `spinajs doctor` | Two routes with the same method and path, compared as Express does. |
| [HTTP002](HTTP002.md) | error | `spinajs doctor` | A route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or on its class. |
| [HTTP003](HTTP003.md) | warning | `spinajs doctor` | A route answering at a path with `//`. |
| [HTTP004](HTTP004.md) | warning | `spinajs doctor` | A route that an earlier parameterised route of the same controller and method shadows. |
| [HTTP005](HTTP005.md) | warning | `spinajs doctor` | A whole-body `@Body() x: T` or `@AsModel() x: T` where `T` has a property `x`. |
| [HTTP006](HTTP006.md) | warning | `spinajs doctor` | A route marked `@Public` that also has `@Access` or `@Policy` on it or on its class. |
| [HTTP007](HTTP007.md) | warning | `spinajs doctor`, `spinajs build` | A route that returns `Page<T>` or `CursorPage<T>` but has no page parameter. |

## CFG · Configuration

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [CFG001](CFG001.md) | warning | `spinajs doctor` | A configuration path read in code whose module has no schema. |
| [CFG002](CFG002.md) | error | `spinajs doctor --config` | A `system.dirs.*` entry that does not exist. |
| [CFG003](CFG003.md) | info / warning | `spinajs doctor` | A registration whose config condition is unmet (`--config`), or one the compiler could not decide. |
| [CFG004](CFG004.md) | error | `spinajs doctor` | A name in `http.routes.middlewares` that no registered `RouteMiddleware` has. |
| [CFG010](CFG010.md) | warning | `spinajs build` | A configuration schema that is not a literal with `$id` and `$configurationModule`. |

## BLD · Build fragments

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [BLD001](BLD001.md) | error | `spinajs doctor` | A dependency fragment older than its build output, or missing. |

## ORM · Models and queries

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [ORM001](ORM001.md) | warning | `spinajs doctor` | A model loaded by `@FromModel` that is not an `@AccessResource`. |
| [ORM101](ORM101.md) | warning / error | `spinajs build` | A relation read inside a loop over rows that never populated it (an error with strict columns). |
| [ORM102](ORM102.md) | warning / error | `spinajs build` | A query awaited inside a loop, N+1 (an error with strict columns). |

## SCH · Schemas

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [SCH001](SCH001.md) | warning / info | `spinajs build` | A type with no JSON Schema form, emitted as `{}`. |
| [SCH002](SCH002.md) | warning | `spinajs build` | A type nested deeper than 20 levels. |
| [SCH003](SCH003.md) | warning | `spinajs doctor` | An explicit `@Schema` that differs from the schema derived from its class. |
| [SCH004](SCH004.md) | warning | `spinajs build` | A Standard Schema (such as zod) whose JSON Schema the build cannot read. |
| [SCH005](SCH005.md) | warning | `spinajs build` | Two different types that derive to one schema `$id`. |
| [SCH006](SCH006.md) | warning | `spinajs build` | An explicit `@Schema` the build cannot fully evaluate. |

## SOCK · Socket contracts

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [SOCK001](SOCK001.md) | error | `spinajs doctor` | A command or event of the bound contract with no handler, or a bound contract missing from the manifest. |
| [SOCK002](SOCK002.md) | warning | `spinajs doctor` | A handler payload that accepts less than the contract lets a client send. |
| [SOCK003](SOCK003.md) | warning | `spinajs doctor` | A handler result that breaks what the contract promises: a wider type, an unlisted enum value or union member, `null`, or a promised field dropped or made optional. |
| [SOCK004](SOCK004.md) | warning | `spinajs build` | A bound contract the build cannot resolve; the controller stays unbound. |
| [SOCK005](SOCK005.md) | error | `spinajs doctor` | Two `defineContract` declarations with one id. |
| [SOCK006](SOCK006.md) | warning | `spinajs doctor` | A `$data` pointer that names no property, or an optional one. |

## TEN · Tenancy

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [TEN002](TEN002.md) | warning | `spinajs doctor` | An `sql` template on a row-mode tenant table with no predicate on its tenant column. |
| [TEN003](TEN003.md) | warning | `spinajs doctor` | A unique index of a row-mode tenant model without the tenant column. |
| [TEN004](TEN004.md) | warning | `spinajs doctor` | A route, schedule or job that declares no tenancy in an app with tenant models. |
| [TEN005](TEN005.md) | warning | `spinajs doctor` | An across-tenants call whose reason is not a string literal. |
| [TEN006](TEN006.md) | error | `spinajs doctor` | A schema-mode tenant model on a connection that is neither PostgreSQL nor PGlite, or (`--config`) on PGlite without `Options.Shared`. |
| [TEN007](TEN007.md) | error | `spinajs doctor` | `.acrossTenants()` on a schema-mode tenant model. |
| [TEN008](TEN008.md) | warning | `spinajs doctor` | The across-tenants mark of `@spinajs/tenancy-orm` used by hand. |
| [TEN009](TEN009.md) | warning | `spinajs doctor` | `TenantMiddleware` in `http.routes.middlewares` with options. |
| [TEN010](TEN010.md) | warning | `spinajs doctor` | An entry point with no tenant scope that reaches a query on a tenant model. |
| [TEN011](TEN011.md) | warning | `spinajs doctor` | A one-tenant entry point that reaches an across-tenants call. |
| [TEN013](TEN013.md) | error | `spinajs doctor` | A schema-mode tenant model that is an `@AccessResource`. |
| [TEN014](TEN014.md) | warning | `spinajs doctor` | A tenant model with `rls` on a connection that is neither PostgreSQL nor PGlite. |
| [TEN016](TEN016.md) | warning | `spinajs build` | A `registerTenantModel()` call whose first argument names no class. |

## PRV · Privacy

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [PRV001](PRV001.md) | warning | `spinajs build` | A `registerDataSubject()` or `registerPersonalData()` call whose first argument names no class. |

## AUTHZ · Authorization

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [AUTHZ001](AUTHZ001.md) | warning | `spinajs doctor` | An entry point that reaches a multi-row read of an access resource with no scope. |
| [AUTHZ002](AUTHZ002.md) | warning | `spinajs doctor` | An entry point that reaches an update or delete of an access resource with no scope. |
| [AUTHZ003](AUTHZ003.md) | error / warning | `spinajs doctor` | A socket command or event with no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup`. |
| [AUTHZ004](AUTHZ004.md) | warning | `spinajs doctor` | A queue handler with neither `@Job({ access })` nor `@SystemTask(reason)`. |
| [AUTHZ005](AUTHZ005.md) | warning | `spinajs doctor --config` | A checked permission that is not in the catalogue. |
| [AUTHZ006](AUTHZ006.md) | warning | `spinajs doctor` | A `runAs(SYSTEM, reason)` whose reason is not a string literal. |
| [AUTHZ007](AUTHZ007.md) | warning | `spinajs doctor` | A resource extractor whose type the permission is not checked on, or a `fromModel` of a model that is no access resource. |
| [AUTHZ008](AUTHZ008.md) | warning | `spinajs doctor --config` | A route checking a `fields: true` permission without `{ fields: 'filter' }`. |
| [AUTHZ009](AUTHZ009.md) | warning | `spinajs doctor` | A schedule, CLI command or system job with no `@SystemTask(reason)`. |
| [AUTHZ010](AUTHZ010.md) | info | `spinajs build` | An `authz` section with no policy IR file. |
| [AUTHZ011](AUTHZ011.md) | warning | `spinajs build` | A policy IR file that cannot be read or is not valid. |
| [AUTHZ012](AUTHZ012.md) | error | `spinajs build` | A class registered twice as an access resource with different options. |
| [AUTHZ013](AUTHZ013.md) | warning | `spinajs build` | `@Access` or `@Policy` on a socket controller or handler. |

## CACHE · Caching

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [CACHE001](CACHE001.md) | warning | `spinajs doctor` | `CacheControl` or `@ResponseCache` on a route where it never works. |
| [CACHE002](CACHE002.md) | warning | `spinajs doctor` | A reply redacted per caller (`@Access` with `fields`) that is cached for more callers. |
| [CACHE003](CACHE003.md) | warning | `spinajs doctor` | An `sql` template that writes the table of a cacheable model. |
| [CACHE004](CACHE004.md) | warning | `spinajs doctor` | A `public` reply of a guarded route that names no `vary`. |
| [CACHE005](CACHE005.md) | warning | `spinajs build`, `spinajs doctor` | A `.cache()` call that throws when the query runs. |
| [CACHE010](CACHE010.md) | warning | `spinajs build`, `spinajs doctor` | A `@ResponseCache` route that reaches a read filtered by `.accessible()`. |

## WF · Workflows

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [WF001](WF001.md) | error | `spinajs doctor` | Two `@Workflow` classes with one name and version. |
| [WF002](WF002.md) | warning | `spinajs doctor` | A permissioned signal wait while only `DenyAllSignalAuthorizer` is registered. |
| [WF003](WF003.md) | info | `spinajs doctor` | More than three registered versions of one workflow. |
| [WF004](WF004.md) | warning | `spinajs build` | `Date.now()`, `new Date()` or `Math.random()` in `run()` outside a step. |
| [WF005](WF005.md) | warning | `spinajs build` | A `waitForEvent` name with `#` or `*`. |
| [WF006](WF006.md) | warning | `spinajs build` | A `@Workflow` name or version the build cannot read. |
| [WF007](WF007.md) | error | `spinajs build` | A `@Workflow` name or version the registry refuses at start. |

## SQL · SQL templates

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [SQL001](SQL001.md) | error | `spinajs doctor` | A template that does not parse in the dialect of its connection. |
| [SQL002](SQL002.md) | error | `spinajs doctor` | A table no model maps. |
| [SQL003](SQL003.md) | error / warning | `spinajs doctor` | A column no model declares (error on an exhaustive model), or one whose prefix does not provide it (error). |
| [SQL004](SQL004.md) | error | `spinajs doctor` | An unqualified column of more than one table. |
| [SQL005](SQL005.md) | error | `spinajs doctor` | A declared `sql<R>` row that differs from the query's row. |
| [SQL006](SQL006.md) | error | `spinajs doctor` | An `INSERT` whose `VALUES` row does not match its column list. |
| [SQL010](SQL010.md) | info | `spinajs doctor` | A dynamic template, which is not checked. |
| [SQL011](SQL011.md) | warning | `spinajs doctor` | A connection with templates and no dialect. |

## CMP · Compiler

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [CMP001](CMP001.md) | info | `spinajs build` | A decorator argument the build cannot evaluate; the manifest records `undefined`. |
| [CMP002](CMP002.md) | info | `spinajs build` | A `@response` JSDoc tag that does not start with a status. |
| [CMP003](CMP003.md) | info | `spinajs build` | A registration inside a function, loop or branch, which the build cannot decide. |
| [CMP004](CMP004.md) | info | `spinajs build` | An exception response whose HTTP status the build cannot read. |
| [CMP005](CMP005.md) | warning / info | `spinajs build` | A token key the build cannot read, or a route argument a custom `@Hydrator` converts. |
| [CMP006](CMP006.md) | warning | `spinajs build` | An app class that no scan of its section's `system.dirs` loads. |
| [CMP007](CMP007.md) | error | `spinajs build` | No `system.dirs` entry maps to a source folder of the app; no manifest is written. |
| [CMP008](CMP008.md) | warning | `spinajs build` | A `system.dirs` entry with no source folder behind it. |
| [CMP009](CMP009.md) | info / warning | `spinajs build` | A controller base from a package whose manifest fragment is unreadable or missing. |
| [CMP010](CMP010.md) | warning | `spinajs build` | An `@SqlDialect` class the build cannot record. |
| [CMP011](CMP011.md) | info | `spinajs build` | A class that extends a class with a framework base's name declared elsewhere. |

## PLG · Compiler plugins

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [PLG001](PLG001.md) | info | `spinajs build` | A plugin of a dependency that `spinajs.compilerPlugins` does not allow, so it was not run. |
| [PLG002](PLG002.md) | error | `spinajs build`, `spinajs doctor` | A plugin file that is missing, does not load, or lies outside its package. |
| [PLG003](PLG003.md) | error | `spinajs build`, `spinajs doctor` | A default export that is no plugin, or one built on another copy of `@spinajs/compiler-api`. |
| [PLG004](PLG004.md) | error | `spinajs build`, `spinajs doctor` | A plugin that names itself after another package. |
| [PLG005](PLG005.md) | error | `spinajs build` | Plugins that wait for each other. |
| [PLG006](PLG006.md) | error | `spinajs build`, `spinajs doctor` | An invalid `spinajs.compilerPlugins` list, or an invalid plugin declaration. |
| [PLG007](PLG007.md) | error | `spinajs build` | A section `analyze` returned that `writes` does not name. |
| [PLG008](PLG008.md) | error | `spinajs build` | Two plugins that write the same key of `authz` or `tenancy`. |
| [PLG009](PLG009.md) | error | `spinajs build` | An `amend` hook that returns no entry, or changes or removes a field. |
| [PLG010](PLG010.md) | info | `spinajs build` | `@spinajs` markers of a package `spinajs.compilerPlugins` does not allow. |
| [PLG011](PLG011.md) | error | `spinajs build` | A plugin hook that throws. |

## AIT · AI tools

Reported by the [compiler plugin](../../ai-tools/06-compiler-plugin.md) of `@spinajs/ai-tools` and its [doctor rules](../../ai-tools/07-doctor-rules.md), in an app that has the package.

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [AIT001](AIT001.md) | error | `spinajs doctor` | An AI tool that does not state who may call it. |
| [AIT002](AIT002.md) | error | `spinajs doctor` | Two AI tools with one name. |
| [AIT006](AIT006.md) | warning | `spinajs doctor` | A service or function tool without a description. |
| [AIT007](AIT007.md) | warning | `spinajs doctor` | A service or function tool without an output schema. |
| [AIT100](AIT100.md) | error | `spinajs build` | An AI tool mark with an option the build cannot read. |
| [AIT101](AIT101.md) | error | `spinajs build` | `aiToolForRoute` that names no route the build knows. |
| [AIT102](AIT102.md) | error | `spinajs build` | An AI tool marked `effect: 'read'` on a `PUT`, `PATCH` or `DELETE` route. |

## CLI · Command line

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [CLI001](CLI001.md) | warning | `spinajs build` | A build run from another folder than its `tsconfig`'s. |
| [CLI002](CLI002.md) | error | `spinajs build` | A written manifest that fails its JSON Schema; the file is removed. |
| [DOCTOR](DOCTOR.md) | error | `spinajs doctor` | A manifest that cannot be read: missing, not JSON, another `manifestVersion` or failing its schema. |

## TYP · Runtime types

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [TYP001](TYP001.md) | info | `spinajs build` | A route argument, socket payload or injected property whose class is not exported. |
| [TYP002](TYP002.md) | info | `spinajs build` | Such a type declared in a package without a manifest fragment or in an ambient module. |

## Severity and exit code

- Each diagnostic has a severity: `error`, `warning` or `info`.
- `spinajs doctor` exits with `1` when a diagnostic reaches the `--fail-on` severity, `error` by default, otherwise with `0`. See [Exit code](../doctor.md#exit-code).
- `spinajs build` prints its diagnostics and a count per severity. It exits with `1` on an `error`, and with `--fail-on-warning` also on a `warning`. `CMP007` and `CLI002` also stop it before the manifest is kept. See [`spinajs build`](../../cli/08-command-reference.md#build).

In the Output of each page, line numbers count from the first line after the sample's file-name comment.

## Related

- [`spinajs doctor`](../doctor.md): the rules, own packages, and how to silence a finding.
- [Authz flow findings](../authz-flow.md): what the build follows from an entry point to a query.
- [N+1 diagnostics](../n-plus-one.md): how the build finds a query in a loop.
- [Manifest](../../manifest/README.md): the file that doctor reads.
