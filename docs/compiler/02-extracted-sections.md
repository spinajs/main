# Extracted sections

`spinajs build` turns declarations in the source into sections of the manifest. This page lists what is recognised for each section and what is recorded. The exact shape of each entry is in [Manifest format](../manifest/01-manifest-format.md).

Three rules hold for every section:

- **The declaring package decides for classes and functions.** `BaseController` counts when it is the one of `@spinajs/http`, also under an import alias. Your own class of the same name does not. The same holds for the access guards (`@Access`, `@Policy`, `@SocketAccess`, `@SocketPolicy`): a guard of your own with that name, also one that wraps the framework's or `const Access = FrameworkAccess`, is not read. `@AllowAnonymous`, `@Hidden` and `@Schema` count either way, by package or by the written name, so a wrapper of your own named like them works too.
- **Do not rename other decorators on import.** Routes, arguments, columns and most other decorators are matched by the name written in the source: `import { Get as Read }` hides the route.
- **Only what can be read is recorded.** The compiler evaluates literals, enum members, `const` values, string members of an `as const` object, `as`, `satisfies`, `!` and `Object.freeze`. A `let`, a call or a computed value is left out, and [CMP001](diagnostics/CMP001.md) says so.

## Overview

| Section | Recognised source |
| --- | --- |
| `services` | `@Injectable()` classes; `DI.register(X).as(…)`, `.asSelf()`, `.singleInstance()` chains |
| `values` | `.asValue(…)` and `.asMapValue(…)` on such a chain; `registerConfigurationSchema` calls |
| `controllers`, `controllerBases` | Classes with a route decorator and classes that extend `BaseController`, their routes and arguments, see [Controllers and routes](#controllers-and-routes) |
| `socketControllers`, `socketControllerBases` | `@SocketController` classes, see [Socket controllers](#socket-controllers) |
| `socketContracts` | `const X = defineContract<T>()` of `@spinajs/http-socket-common` |
| `configModules` | `registerConfigurationSchema` with a literal schema that has `$id` and `$configurationModule` |
| `configUsages` | `@Config('a.b')`, `@AutoinjectService('a.b')`, `@AutoinjectNamedService('a.b', …)`, `@AutoinjectNamedServices('a.b', …)`, and `.get('a.b')` on a configuration object. The path may be a constant; one that cannot be read is left out without a note |
| `models` | `@Model` classes with their columns, relations and indexes |
| `migrations` | `@Migration(connection, { Env })` |
| `schedules` | `@Schedule(name, options)` |
| `commands` | Classes that extend `CliCommand` with `@Command`, `@Option` and `@Argument`. The name is the first word of the command string |
| `queueMessages` | `@Job` and `@Event` classes. `kind` is `job` or `event`, the payload is the class |
| `workflows` | `@Workflow(name, { version })` classes, see [Workflows](#workflows) |
| `sqlQueries` | `sql` templates of `@spinajs/orm`, see [SQL rules](10-sql-rules.md) |
| `sqlDialects` | `@SqlDialect(profile)` classes of ORM drivers |
| `cacheModels` | `@Cacheable(options)` and `registerCacheable(Model, options)` of `@spinajs/cache-orm` |
| `personalData` | `@DataSubject`, `@PersonalData` and `@PersonalData.Model` of `@spinajs/privacy`, see [Personal data](#personal-data) |
| `aiTools` | Nothing the compiler recognises itself: the [compiler plugin of `@spinajs/ai-tools`](../ai-tools/06-compiler-plugin.md) fills it from `@AiTool`, `aiToolForRoute` and `defineAiTool` |
| `authz` | Access resources, permissions, entry points with their guards, and the [flow findings](authz-flow.md) |
| `tenancy` | Tenant models, declared tenancy of entry points, and escapes, see [Tenancy](#tenancy) |
| `classProperties` | Decorated properties of a package built without decorator metadata, see [Runtime types](04-runtime-types.md#builds-without-decorator-metadata) |
| `schemas` | The JSON Schemas, see [Schema derivation](05-schema-derivation.md) |
| `diagnostics` | What the build reported |

`sqlQueries`, `sqlDialects`, `cacheModels`, `personalData`, `aiTools`, `workflows`, `authz`, `tenancy`, `classProperties` and the two `…Bases` sections are absent when they would be empty.

## Services

An entry records `registeredAs`, the lifetime, the `@Inject` constructor tokens, the injected properties and the `DI.resolve(…)` calls inside methods. `async` is set for an `AsyncService` and `bootstrapper` for a `Bootstrapper` of `@spinajs/di`.

### Conditions

A service, value or controller that is registered conditionally carries a `condition`:

| Registration | `condition` |
| --- | --- |
| Behind a `@Config` property or a `config.get(…)` check | `{ kind: 'config', path }` |
| Directly in `bootstrap()` of a `Bootstrapper` | none: every boot runs it |
| Anything the compiler cannot decide: a loop, an arbitrary expression, code after a `return`, a callback, another function | `{ kind: 'dynamic', reason }` and [CMP003](diagnostics/CMP003.md) |

An entry with a condition is kept, never dropped. The `when` option of `@Injectable(T, { when })` and `.as(T, { when })` is no condition: the class is registered everywhere, and only `Array.ofType(T).for(context)` filters it at run time.

## Controllers and routes

A route records its method, path, arguments, return type, guards and middlewares. [Route wire format](03-route-wire-format.md) explains `fullPath`, `kind` and `wire`.

- **Guards.** `@Policy`, `@Access`, `@AllowAnonymous`, `@Public(reason)` and `@TelemetryAccess` of `@spinajs/telemetry` on the class and on the route.
- **Middlewares.** `@Middleware(Type, …options)`, and the decorators that mount one, recorded as that middleware's class with their literal arguments as `decoratorArgs`:

  | Package | Decorators |
  | --- | --- |
  | `@spinajs/http` | `@Accepts`, `@BotCheck`, `@Consumes`, `@Deadline`, `@Deprecated`, `@Idempotent`, `@NoCompression`, `@RateLimit`, `@SlowThreshold` |
  | `@spinajs/authn-http` | `@IpThrottle` |
  | `@spinajs/authz-http` | `@Unscoped` |
  | `@spinajs/cache-http` | `@ResponseCache` |
  | `@spinajs/tenancy-http` | `@TenantRoute`, `@NoTenant`, `@AllTenants` |

- **Documentation.** The JSDoc tags `@summary`, `@description`, `@tags`, `@deprecated` and `@response` fill `doc`.
- **Return type.** `Promise` and the response classes are unwrapped, see [Schema derivation](05-schema-derivation.md#promise-and-response-wrappers).

### Filtered replies

`@Access(…, { fields: 'filter' })` and `'filter-rows'` are recorded as the `AuthzFieldsMiddleware` they mount, so that OpenAPI and the client know the reply can miss fields. The same is recorded when the build cannot read `fields`: a filtered reply must not be documented, or cached, as a complete one.

Arguments spread from an array constant are read as if written inline, all options included. A spread the build cannot read keeps the rule with `access: []`, or with the literal permission before it, and counts as filtering. Both cases give a [CMP001](diagnostics/CMP001.md) note. A permission the build cannot read, also one of a list, gives `access: []` too.

### Inherited routes

The entry of a concrete controller also holds the routes it inherits, before its own, in the order the runtime serves them:

- they are mounted under the subclass's `@BasePath`, or the nearest inherited one;
- an own `@Access` or `@Idempotent` replaces the inherited one; `@Policy` and other middlewares add up;
- argument and response types are the ones the subclass binds: `extends BaseCrud<ArticleDto>` records `ArticleDto`;
- `bases` lists the ancestors, nearest first, and `inheritedFrom` on a route names the one that declared it.

`controllerBases` keeps the entry of the base itself. An abstract class that declares only `@BasePath` or guards is there too.

A base in a dependency is read from the dependency's manifest fragment, because a `.d.ts` file has no decorators. Without a readable fragment its routes are unknown, and the build reports [CMP009](diagnostics/CMP009.md).

## Socket controllers

An entry records commands, events and `@FromDI()` arguments, with `@SocketPolicy`, `@SocketPolicyGroup`, `@SocketAccess` and `@UseSocketMiddleware` of the class and of each handler.

- `idempotent`, `ordered` and `timeoutMs` of a command are recorded when literal.
- `@Payload(schema)` records the schema as `payloadSchema`, under the name `spinajs/<package>/<Class>.<method>.payload` and not under its own `$id`; the runtime validates with it instead of the derived one.
- `@SocketAccess` is recorded as the policy group the server mounts, with the scope `class` or `handler`. Its options `allowAnonymous`, `resource` and `unfilteredInput` are in `authz.entryPoints`.
- An option of `@SocketAccess` that the build cannot read is recorded in its less strict form, so that no rule takes the entry for safer than it is: `allowAnonymous` as open, `unfilteredInput` as skipping the filter, `fields` as `'filter'`. A CMP001 note names it.
- `@Access` and `@Policy` do nothing on a socket controller, see [AUTHZ013](diagnostics/AUTHZ013.md).

Commands and events are inherited as the runtime merges them: an own command with the same method, or an own event with the same method or name, wins. A command redeclared with `@Command()` alone keeps the guards of the base handler. An abstract class that declares only guards or middlewares counts too, and is in `socketControllerBases`.

Rebuild a package that ships a base controller after you upgrade the compiler. A fragment of an older compiler may lack the class-level `fields` or the event's method, and then a subclass is typed less exactly.

## Models

Columns are the class fields; `@Virtual`, `@Query` and `@Ignore` fields are left out. `@Primary`, the relation decorators, `@Connection`, `@AccessResource` and `@Index` are recorded. A `@Model` of another package makes no model. One whose origin the build cannot resolve does.

## Workflows

`version` is 1 when it is not stated. `signals` lists the names of the `ctx.waitForEvent` calls in `run()` with their `permission`, each once. A name that cannot be evaluated is recorded as `'*'`. A class with an unreadable or refused name is left out, see [WF006](diagnostics/WF006.md) and [WF007](diagnostics/WF007.md).

## Personal data

Recorded are the decorators, and the calls `registerDataSubject(Model, …)` and `registerPersonalData(Model, column, …)` whose first argument names a class. A call with a loop variable gives [PRV001](diagnostics/PRV001.md).

- A model takes the declarations of its base classes, also of a base in a dependency. The nearest declaration of the model and of each column wins.
- Only the class that is marked or registered is a data subject, not its subclasses.
- Within a file the last declaration of a key wins, as at run time. Across files the order in which modules load may differ from the order the build reads them, so declare a key once.
- `erasedValue` is recorded as `unique` or `constant`, never the value.

See [Personal data](../manifest/07-recorded-facts.md#personal-data) in the manifest.

## Tenancy

Recorded are `@Tenant` and `registerTenantModel(Model, …)`; `@TenantRoute`, `@NoTenant` and `@AllTenants` on a route or its controller; the `tenancy` option of `@Job` and `@Schedule`; and calls of `.acrossTenants(reason)` and `runAcrossTenants(reason, fn)`.

- A model takes the tenant of its nearest tenant base class. The first `@Tenant` or `registerTenantModel` of a class wins.
- A route takes the nearest decorator on its method, base classes included, else the nearest on a class of the chain.
- Every entry point of the package is listed. One that declares nothing has `none`. The app build changes that to `required` for a route when `http.routes.middlewares` mounts `TenantMiddleware` without options.
- A reason is recorded only when it is a string literal written in place, see [TEN005](diagnostics/TEN005.md).

What the rules do with this is in [Tenancy rules](11-tenancy-rules.md).

## Configuration schemas

A part of a schema that the compiler cannot read, such as a sub-schema built by a call, is left out, and the schema is marked `x-explicit: 'partial'`. `defaultsFile` is set when `src/config/<module>.ts` exists. A schema that is no literal at all gives [CFG010](diagnostics/CFG010.md).

## Related

- [Manifest format](../manifest/01-manifest-format.md)
- [Build API](01-build-api.md)
- [Diagnostic codes](diagnostics/README.md)
