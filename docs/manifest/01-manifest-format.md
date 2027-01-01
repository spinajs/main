# Manifest format

The application manifest is one JSON file, `app.manifest.json`, that lists what a build found in an app and in its packages. Read this page when you write a check, a generator or any other tool over a manifest. To load one, see [Reading a manifest](02-reading-a-manifest.md).

There are two documents with almost the same sections:

| Document | Type | Written by | Describes |
| --- | --- | --- | --- |
| Manifest, `app.manifest.json` | `Manifest` | `spinajs build` | The app and every package it uses, merged |
| Fragment, `lib/manifest.fragment.json` | `ManifestFragment` | The build of one package | One package. Its `package.json` names the file in `spinajs.manifest` ([The fragment contract](../compiler/01-build-api.md#the-fragment-contract)) |

The types below are exported by `@spinajs/manifest`. [What is extracted](../compiler/README.md#what-is-extracted) says which source code fills each section.

## Version, schema and hash

Three checks guard a file. Each reader applies its own part of them:

| Check | Rule | On a mismatch |
| --- | --- | --- |
| Version | `manifestVersion` must equal `MANIFEST_VERSION`, which is `2`. An older and a newer version are both refused | `ManifestVersionError`: `<file>: unsupported manifestVersion 1, this reader supports 2`. No mode falls back to discovery: `prefer` fails too |
| JSON Schema | The document must match `Manifest` or `ManifestFragment` of `manifestSchema` | `ManifestValidationError` with one message per problem, such as `$.app.name: required` |
| Hash | `hash` must equal `hashManifest(manifest)`. Only a manifest has one | `require` throws `<file> is stale or edited: hash mismatch, run spinajs build`. `prefer` warns and falls back to discovery |

Which reader checks what:

| Reader | Version | Schema | Hash |
| --- | --- | --- | --- |
| `readManifest`, `readManifestObject`, `readFragment` | Yes | Yes | No |
| `loadRuntimeManifest`, which the boot uses | Yes | Only when the hash does not match, `app.root` is not a string, or validation is forced | Yes |

- **Additions keep the version.** A new section or field is optional and the schema accepts fields it does not know. An old reader opens a newer file, and a new reader must expect the field to be absent.
- **A new version is not readable by an old package.** Rebuild the app and its packages with matching `@spinajs/*` versions.
- **Absent means "not stated".** An optional section is left out when it is empty. A fragment built by an older compiler lacks newer fields, so do not read their absence as "no".

`hash` is the SHA-256 of the manifest as canonical JSON: keys sorted, `undefined` members dropped. `app.root`, `hash`, `generatedAt` and `compilerVersion` do not count. Two builds of the same code in different folders therefore give the same hash. Everything else counts, `buildEnv` included.

## Top-level members

Members of a `Manifest` that a fragment does not have:

| Member | Content |
| --- | --- |
| `app` | `name`, `version`, `root` (absolute path on the build machine) and `outDir` |
| `packages` | One item per package with a fragment: `name`, `version`, `entry`, `outDir`, `fragment` (path from `app.root`) and `configFiles` |
| `buildEnv` | The `APP_ENV` the build read `system.dirs` under |
| `schemaDerivation` | `false` after `spinajs build --no-schemas`, else absent |
| `globalRouteMiddlewares` | `GlobalMiddlewareRef[]`: `http.routes.middlewares` by `type`, with `fromClass` and `withOptions` flags. Option values are never recorded |
| `tenancyDefaults` | `ModelTenant`: `isolation`, `column` and `rls` of `tenancy.orm` |
| `compilerVersion` | The `@spinajs/compiler` version that built the file |
| `generatedAt`, `hash` | Build time and the hash above |

A `ManifestFragment` has `package` instead of `app` and `packages`: `name`, `version`, `entry`, `outDir` and `configFiles`.

Both have `manifestVersion` and the sections below. **Required** sections are always there, empty when nothing was found.

## Sections

| Section | Entry type | Required | One entry is |
| --- | --- | --- | --- |
| `services` | `ServiceEntry` | Yes | A class registered in DI |
| `values` | `ValueEntry` | Yes | An `asValue` or `asMapValue` registration |
| `controllers` | `ControllerEntry` | Yes | An HTTP controller with its routes |
| `controllerBases` | `ControllerEntry` | No | A controller nothing mounts, whose routes a subclass inherits |
| `socketControllers` | `SocketControllerEntry` | Yes | A socket controller with its commands and events |
| `socketControllerBases` | `SocketControllerEntry` | No | The same for a base that is not mounted |
| `socketContracts` | `SocketContractEntry` | Yes | A `defineContract` declaration |
| `classProperties` | `ClassPropertiesEntry` | No | Injected properties of one class, in a build without decorator metadata |
| `configModules` | `ConfigModuleEntry` | Yes | A registered configuration schema |
| `configUsages` | `ConfigUsageEntry` | Yes | One read of a configuration path |
| `models` | `ModelEntry` | Yes | An ORM model |
| `migrations` | `MigrationEntry` | Yes | A migration |
| `schedules` | `ScheduleEntry` | Yes | A `@Schedule` class |
| `commands` | `CliCommandEntry` | Yes | A CLI command |
| `queueMessages` | `QueueMessageEntry` | Yes | A `@Job` or `@Event` class |
| `workflows` | `WorkflowEntry` | No | A `@Workflow` class |
| `scanFiles` | `ScanFile` | No | A file without a listed class that a directory scan imports |
| `sqlQueries` | `ModelSqlQuery` | No | A `sql` template |
| `sqlDialects` | `SqlDialectEntry` | No | A SQL dialect a driver declares |
| `cacheModels` | `CacheModelEntry` | No | A cacheable model ([Cache facts](07-recorded-facts.md#cache-facts)) |
| `personalData` | `PersonalDataEntry` | No | A personal-data declaration ([Personal data](07-recorded-facts.md#personal-data)) |
| `aiTools` | `AiToolEntry` | No | A tool for AI agents ([AI tool facts](07-recorded-facts.md#ai-tool-facts)) |
| `authz` | `AuthzSection` | No | One object, not a list ([Authorization facts](07-recorded-facts.md#authorization-facts)) |
| `tenancy` | `TenancySection` | No | One object, not a list ([Tenancy facts](07-recorded-facts.md#tenancy-facts)) |
| `schemas` | JSON Schema by `$id` | Yes | A derived or explicit schema |
| `diagnostics` | `Diagnostic` | Yes | A build finding: `code`, `severity` (`error`, `warning`, `info`), `message` and `source` |

## Shared types

| Type | Members | Meaning |
| --- | --- | --- |
| `SourceRef` | `file`, `line`, `col`, `package` | Where the declaration is. `file` is relative to the package root: `src/x.ts` in the package's own source. Turn it into the built file with `manifestFileFor` |
| `Condition` | `{ kind: 'config', path }` or `{ kind: 'dynamic', reason }` | The registration does not always run: it depends on a configuration value, or the build could not decide |
| `MountedBy` | `'di'` | On a class outside the scanned dirs. The manifest never loads it; it runs only if something registers it ([The app's own classes](05-the-apps-own-classes.md)) |
| `NotExported` | `false`, in `exported` | The class registers itself on import and its module does not export it |
| `TypeRef` | `text`, `schema?`, `ref?`, `refProblem?` | A TypeScript type: its name for people, the `$id` of its schema in `schemas`, and the runtime constructor |
| `RuntimeTypeRef` | `package`, `file`, `export` | Where a runtime type lives. `package: 'global'` names a global such as `Date` |
| `PolicyRef` | `type`, `options?` | A policy. In a `PolicyRef[][]`, one inner list must pass as a whole, and one passing inner list is enough |
| `MiddlewareRef` | `type`, `options?`, `decoratorArgs?` | A route or socket middleware with its literal arguments |

`ManifestSection` names the five sections that load classes: `controllers`, `socketControllers`, `schedules`, `commands` and `migrations`. A `ScanFile` is `{ section, source }` for one of them.

## Services and configuration

**`ServiceEntry`**

| Member | Meaning |
| --- | --- |
| `id`, `className` | `<package>:<className>` and the class name |
| `registeredAs` | DI keys the class is bound to |
| `lifetime` | `Lifetime`: `singleton`, `new-instance`, `per-child` or `per-instance-check` |
| `async`, `bootstrapper` | The class extends `AsyncService` or `Bootstrapper` |
| `ctorInjects`, `ctorConcrete?` | Constructor keys by position, and which of them are concrete classes |
| `propertyInjects` | `PropertyInject[]`: `property`, `token`, `optional`, `array`, and `lazy`, `concrete`, `check` or `tokenRef` when they apply |
| `imperativeResolves?` | `DI.resolve(X)` calls inside methods: `token`, `method`, `awaited`, `source` |
| `condition?` | See `Condition` above |

- **`ValueEntry`**: `token`, `kind` (`value` or `map`), `mapKey`, and `value` when it is a literal.
- **`ClassPropertiesEntry`**: `id`, `className` and `properties`, a `PropertyInject[]`.
- **`ConfigModuleEntry`**: `module`, `schemaId` (a key of `schemas`) and `defaultsFile`.
- **`ConfigUsageEntry`**: the `path` that is read and its `source`.

## Controllers and routes

**`ControllerEntry`** has `className`, `basePath` (as declared, `null` without `@BasePath`), `basePathConfig`, `mountPath` (the base in effect), `policies`, `middlewares`, `access`, `allowAnonymous`, `public`, `routes`, `bases` (ids of the merged ancestors), `condition` and `mountedBy`.

**`RouteEntry`**

| Member | Meaning |
| --- | --- |
| `method`, `path`, `handler` | As declared. `method` is lower case; `file` is a file route |
| `fullPath` | The path the route answers at, without the global `http.controllers.route.prefix` |
| `params` | `ParamEntry[]`, see below |
| `returnType` | The reply, unwrapped from `Promise` and the response wrappers |
| `pagination?` | `RoutePagination` ([Route pagination](07-recorded-facts.md#route-pagination)) |
| `policies`, `middlewares` | The route's own. Those of the class are on the controller |
| `access?`, `allowAnonymous?`, `public?` | `@Access` permissions, `@AllowAnonymous`, and the reason of `@Public` |
| `idempotency?` | `{ required }` of `@Idempotent` |
| `doc?` | `summary`, `description`, `tags`, `deprecated` and `responses` |
| `inheritedFrom?` | Id of the entry that declared the route |

**`ParamEntry`** has `index`, `name` (the name in code), `kind` (`FromBody`, `FromQuery`, `FromDi`, ...), `runtimeType`, `required`, `options`, `schema` (the `$id` of an explicit schema) and `wire`. The kind `Decorated` (`DECORATED_PARAM_KIND`) marks a parameter under a decorator the compiler does not know: its type is recorded, how it binds is not.

`wire` is a `ParamWire`, and says how a client sends the argument:

| Member | Values |
| --- | --- |
| `in` (`WireLocation`) | `query`, `path`, `body`, `header`, `cookie`, `multipart`, or `none` for an argument the server fills in |
| `name?` | The key on the wire; absent for `whole` |
| `shape` (`WireShape`) | `value`: one plain string. `json`: `JSON.stringify(value)` under the name. `whole`: the argument is the whole query, form or body. `field`: one property of the body |
| `multiple?` | Repeated parts or fields under one name |

## Socket controllers and contracts

**`SocketControllerEntry`** has `className`, `prefix`, `contract` (id of a `socketContracts` entry), `access`, `fields`, `policies`, `middlewares`, `commands`, `events`, `diArgs`, `bases`, `mountedBy` and `exported`.

| Type | Members |
| --- | --- |
| `SocketCommandEntry` | `name`, `handler`, `payload`, `result`, `options` (`idempotent`, `ordered`, `timeoutMs`), `policies`, and optional `stream`, `access`, `fields`, `payloadSchema`, `middlewares`, `payloadIndex`, `inheritedFrom` |
| `SocketEventEntry` | `name`, `payload`, and optional `handler`, `payloadSchema`, `payloadIndex`, `access`, `policies`, `inheritedFrom` |
| `SocketContractEntry` | `id`, `exportName`, `commands` (a `SocketContractCommand` with `payload` and `result` by name), `events` and `clientEvents` |

`fields` is `filter` or `filter-rows` when the result is redacted for the caller. `stream: true` means that the handler yields items, and `result` describes one of them.

## Models and SQL

**`ModelEntry`** has `className`, `tableName`, `connection`, `columns`, `relations`, `indexes`, `version` (the `@Version` column), `exhaustive`, `accessResource` and `tenant`.

| Type | Members |
| --- | --- |
| `ModelColumn` | `name`, `type`, `primary`, `nullable` and `sql`, a [`ColumnSqlSpec`](07-recorded-facts.md#models-schema-v2) whose `family` is a `ColumnFamily` such as `integer`, `text` or `uuid` |
| `ModelRelation` | `name`, `kind` (`belongsTo`, `hasMany`, `hasManyToMany`, `forwardBelongsTo`), `target`, and `foreignKey`, `primaryKey`, `junction` when stated |
| `ModelIndex` | `columns`, `unique`, and `name`, `nullsNotDistinct` when stated |
| `ModelTenant` | `isolation` (`row` or `schema`), `column` and `rls`. An absent member takes the value of `tenancyDefaults` |
| `MigrationEntry` | `className`, `connection`, `env`, `file`, `mountedBy` and `exported` |
| `ModelSqlQuery` | See [SQL queries](07-recorded-facts.md#sql-queries). `declaredColumns` holds `SqlRowColumn` items: `name`, `ts` and `nullable` |
| `SqlDialectEntry` | `drivers` (DI tokens of the driver class) and `profile` |
| `CacheModelEntry` | `model`, and `ttl`, `partitionBy`, `cache` when literal |

`SqlDialectProfile` tells the SQL checks of the build and `migrate-diff` what a driver returns: the `name` and `grammar` of the dialect, its `placeholders`, the TypeScript types of columns, `COUNT`, `SUM`, `AVG` and predicates, and how the database treats types, NULLs, identifiers and indexes. A driver author writes one with `@SqlDialect` ([Adding a SQL dialect](../orm-sql/07-adding-a-sql-dialect.md)).

## Schedules, commands, messages and workflows

| Type | Members |
| --- | --- |
| `ScheduleEntry` | `name`, `className`, `options`, `mountedBy`, `exported` |
| `CliCommandEntry` | `name`, `className`, `description`, `options` (`flags`, `description`), `arguments` (`name`, `description`), `parent`, `mountedBy` |
| `QueueMessageEntry` | `className`, `kind` (`job` or `event`), `payload`, `options` |
| `WorkflowEntry` | `name`, `version`, `className`, `signals` (`name`, `permission`), `mountedBy`, `exported`. The signal name `*` stands for a name that is not a literal |

## Authorization and tenancy

`AuthzSection` has `resources`, `permissions`, `entryPoints`, `findings`, `ignores`, `flow`, `ir` and `policyHash`. [Authorization facts](07-recorded-facts.md#authorization-facts) explains each.

`TenancySection` is made of these types. [Tenancy facts](07-recorded-facts.md#tenancy-facts) has the rules behind them.

| Type | Members |
| --- | --- |
| `TenancyModel` | `model` (a `ModelEntry.id`), `tenant`, `source` |
| `TenancyEntryPoint` | `kind`, `id`, `tenancy`, `declared?`, `reason?`, `source` |
| `TenancyEscape` | `kind` (`acrossTenants`, `runAcrossTenants` or `mark`), `reason?`, `model?`, `source` |
| `TenancyIgnore` | `code`, `reason`, `source` |
| `TenancyReach` | `kind` (`query` or `escape`), `entry`, `model?`, `path`, `source` |
| `EntryTenancy` | `required`, `each`, `none` or `all` |
| `TenancyEntryKind` | `route`, `socket-command`, `socket-event`, `queue-handler`, `schedule` or `cli` |
| `TenancyDeclaration` | What the source says: `TenantRoute`, `NoTenant`, `AllTenants`, `carry`, `required`, `none` or `each` |

## Important behaviour

- **Ids name their package.** The merge prefixes ids with `<package>:`, so two packages may have a class of the same name. A socket contract keeps the id it declares.
- **Order is meaningful in `services` and `values`.** Entries of the dependencies come first and the app's own last, because the last registration wins.
- **`policies` of a route are not the whole guard.** Combine them with the controller's, or read `authz.entryPoints`, where the class and handler scopes are combined already.
- **The file is a build product.** `app.root` holds a path of the build machine. Do not commit the manifest and do not edit it.

## Example

### List the tables that hold tenant data

```ts sample title="src/checks/tenant-tables.ts"
import { readManifest } from '@spinajs/manifest';
import type { Manifest, ModelEntry } from '@spinajs/manifest';

function isolationOf(model: ModelEntry, manifest: Manifest): string {
  return model.tenant?.isolation ?? manifest.tenancyDefaults?.isolation ?? 'row';
}

async function main(): Promise<void> {
  const manifest = await readManifest('app.manifest.json');

  for (const model of manifest.models.filter((m) => m.tenant !== undefined)) {
    console.log(`${model.tableName}: ${isolationOf(model, manifest)} (${model.source.package})`);
  }
}

void main();
```

## Related

- [Reading a manifest](02-reading-a-manifest.md): load, validate and resolve files.
- [Tools over a manifest](03-tools-over-a-manifest.md): merge, hash, diff, data map and contract checks.
- [`@spinajs/compiler`](../compiler/README.md): what fills each section.
