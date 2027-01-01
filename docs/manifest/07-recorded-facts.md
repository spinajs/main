# Recorded facts

Besides the classes of an app, `spinajs build` records facts about them: who may call an entry point, which tenant it runs in, what is cached, which columns hold personal data, which operations are tools for AI agents. This page explains what each of these sections and fields says, and what it does not. [Manifest format](01-manifest-format.md) lists the types.

## Authorization facts

The `authz` section lists what the build can read about authorization. `resources`: each model that is an access resource (its own `@AccessResource`, its nearest registered base class, or a literal `registerAccessResource(Model, type, options)` call, also on another package's model) with its relation columns: `typeColumn` is the column that names the principal type of an owner or a named relation (without it the principal is a user), `nullable` marks a `@Parent(type, { nullable: true })` column, and `unread` names the ones of the two the build could not read (a `CMP001` note says which), so their absence then says nothing. `column`, `target` and `name` are not covered: a parent target or an option column the build follows to a `let` or a class may be a guess (a `CMP001` note marks it). A registration whose options the build cannot read in full lists the type columns of its owner and relations as unread. A `const` options object whose member is reassigned later is read with its initial value. A fragment built by an older @spinajs/compiler records neither member, so in its relations an absent typeColumn or nullable says nothing. `permissions`: the `<type>:read|create|update|delete` permissions the ORM adapter registers. `entryPoints`: every route, socket command and event, queue job (`job:<Class>`), literal `consume(Event, handler)` call (`event:<Class>`), schedule and CLI command, with its access as OR-of-AND policy groups: the class and handler scopes combined as the runtime combines them, and an `AccessPolicy` group listing its permissions (named `SocketAccessPolicy` on a socket command or event), then one options object with `resource`, `allowAnonymous` and `unfilteredInput` when there are any (`unfilteredInput`: the `@UnfilteredInput(reason)` of an http route, its own (also inherited by a handler a subclass overrides) or else its nearest class's, or the `unfilteredInput` option of `@SocketAccess`); `system` is the `@SystemTask(reason)` of the class. `ignores`: every `// spinajs-authz-ignore AUTHZxxx: <reason>` comment. `findings`: the `AUTHZ001`, `AUTHZ002` and `AUTHZ006` warnings of the compiler's flow pass, one per query or `runAs` site, each with the entry point and call path that reach it ([Authz flow findings](../compiler/authz-flow.md)).

`flow` says how much of the code the flow pass covered, so an empty `findings` list can be weighed. It is required in every `authz` section; merging sums each counter over the fragments.

| Counter | Meaning |
| --- | --- |
| `entryPoints` | Entry points whose handler the pass analysed. |
| `unresolvedRoots` | Entry points whose handler has no body in the package (inherited from a dependency) or cannot be located. |
| `opaqueCalls` | Calls whose callee the program does not determine (a callback parameter, a function-typed property, an overload), function values handed on that it does not determine, and functions whose summary did not settle. |
| `externalCalls` | Calls into dependencies, which the pass does not follow. |
| `foreignModelQueries` | Unscoped query sites of models another package declares; whether those are access resources is not visible in declaration files. |

`ModelEntry.accessResource` is the resource type (`'post'`), absent on a model that is no access resource. `ir` is the canonical policy IR of `authz.ir.json` (written by `spinajs authz:compile`, read by `spinajs build --authz-ir`) and `policyHash` its SHA-256, the hash the app's decision records cite when it was built and booted from the same commit. Without the file the build says so with the info diagnostic `AUTHZ010`; a file that is not a valid policy IR gives the warning `AUTHZ011` and is left out. Permissions declared in configuration are in the IR, not listed separately.

## Tenancy facts

The `tenancy` section holds what a build can read about tenants. A fragment has it only when the package declares something: a tenant model, the tenancy of an entry point, an escape or an ignore comment. An application in which no package does, and that does not mount `TenantMiddleware` on every route, has no section, and its manifest is what it was before.

| Member | Content |
| --- | --- |
| `models` | Each tenant model by `ModelEntry.id`, with what `@Tenant(options)` or `registerTenantModel(Model, options)` states: `isolation` (`row` or `schema`), `column` (the name of the model's tenant column, or `false` for none) and `rls`. An absent member is the `tenancy.orm.*` default of the application. The same object is `ModelEntry.tenant`. The column itself is a property of the model and is listed with its other columns |
| `entryPoints` | Every route, socket command and event, queue handler, schedule and CLI command, under the `id` it has in `authz.entryPoints`, with its `tenancy`, what it `declared` and, for `@AllTenants(reason)`, the `reason` |
| `escapes` | Every `.acrossTenants(reason)` on a query builder and every `runAcrossTenants(reason, fn)` call, with the `reason` and, for a builder, the class name of its `model` when the function shows which model the builder is rooted at. The kind `mark` is code outside `@spinajs/tenancy-orm` that writes the across-tenants mark of a query itself, without a reason (`TEN008`) |
| `reaches` | What the handler of an entry point reaches, by the compiler's flow pass: a `query` on a tenant model outside every tenant scope, or an `escape`. Each names the `entry`, the call `path` and the `model` when it is known. `spinajs doctor` judges them by the tenancy of the entry point (`TEN010`, `TEN011`). Omitted when empty |
| `ignores` | Every `// spinajs-tenancy-ignore TENxxx: <reason>` comment that starts a `//` comment (the same text in a string, a template literal, a block or JSDoc comment or JSX text is none, and so is one after other words of the comment or in a `///` comment) |

`tenancy` is the tenant scope the handler starts in:

| Value | Scope | Declared by |
| --- | --- | --- |
| `required` | one tenant | `@TenantRoute()`, `@Job({ tenancy: 'required' })` |
| `each` | one run per active tenant, each in its own | `@Schedule(name, { tenancy: 'each' })` |
| `all` | every tenant, with a reason | `@AllTenants(reason)` |
| `none` | no scope is guaranteed | `@NoTenant()`, `tenancy: 'none'`, `@Job({ tenancy: 'carry' })`, or nothing at all |

`carry` is `none` because the handler gets a scope only when the emitter had one (`DECLARED_ENTRY_TENANCY` is the table). An entry point that declares nothing has no `declared` member and is `none`: nothing gives it a scope. The one exception is a route of an application whose `http.routes.middlewares` holds `TenantMiddleware` without options: that mount requires a tenant on every route that does not say otherwise, so such a route is `required`. A `TenantMiddleware` entry with options declares the tenancy of those routes in its options, which the build does not record (`withOptions: true`), so they stay `none` and `spinajs doctor` reports each of them (TEN004). The build sees the mount in the configuration it runs with (`Manifest.globalRouteMiddlewares`); a build without configuration, and the fragment of a single package, cannot see it and record `none`. A socket handler runs in the tenant of its connection when the handshake named one, which a build cannot see either, so it is `none` too. A `reason` that is absent means the argument was not a string literal written in place.

The decorators decide; the `TenantMiddleware` reference they leave in a route's `middlewares` is a record of the mount and is not read back. A hand-written `@Middleware(TenantMiddleware, { tenancy: 'none' })` is therefore not a declaration. Under the global mount such a route, or a route of a controller that mounts it so, stays `none` rather than `required`: its own mount replaces the global entry at run time, and the build does not read which declaration it carries.

`mergeFragments` concatenates the sections, dependencies first. Once one package has a section, or the global mount is there, the merged one lists the entry points of every package: a fragment without a section contributes those of its `authz.entryPoints`, as entry points that declare nothing. A model another package registers (`registerTenantModel(JobModel)`) gets `ModelEntry.tenant` in the merged manifest unless it states its own.

A tool that reads the section uses the same rules the merge does: `entryTenancies(manifest)` returns the entry points of a manifest, those of `authz.entryPoints` as undeclared when it has no section (`defaultEntryPoints`); `undeclaredTenancy(kind, globalMount)` is the tenancy of an entry point that declares nothing, and the merge passes `false` for a route that mounts `TenantMiddleware` itself or through its controller; `mountsTenantMiddleware(manifest.globalRouteMiddlewares)` tells whether the global mount without options is there, by the name `TENANT_MIDDLEWARE`, and `mountsTenantMiddlewareWithOptions` whether one with options is.

## Cache facts

`cacheModels` lists every model whose writes `@spinajs/cache-orm` tracks: each `@Cacheable(options)` class, also through a base class, and each `registerCacheable(Model, options)` call, by `ModelEntry.id`, with what the options state as literals (`ttl`, `partitionBy`, `cache`). A fragment has the section only when its package declares such a model; an application without `@spinajs/cache-orm` has none. `spinajs doctor` reads it for `CACHE003`, and `manifest:diff` compares it (see [Cache](diff-and-ci.md#cache)).

## Personal data

`personalData` lists the personal-data declarations of `@spinajs/privacy`, one `PersonalDataEntry` per declaration, by `ModelEntry.id` (also of a model another package declares):

| Declaration | Entry |
|---|---|
| `@DataSubject(options)`, `registerDataSubject(Model, options)` | `subject: true`, `subjectType` |
| `@PersonalData.Model(options)` | no `column`; `erase`, `retention`, `retentionFrom`, `purpose` |
| `@PersonalData(options)` on a column, `registerPersonalData(Model, column, options)` | `column`, `category`, `erasedValue`, `retention`, `retentionFrom`, `purpose` |

`erasedValue` is `unique` for `erasedValue: 'unique'` (erasure writes a value per row, for a column under a unique index) and `constant` for any other literal; the value itself is not recorded. `manifest:diff` compares the section and flags a removed or loosened declaration as a widening (see [Personal data](diff-and-ci.md#personal-data)).

## Data map

`dataMap(manifest)` turns the section into the data map a compliance report or Studio shows: `subjects` (each `@DataSubject` model with its type, the declared `subjectType` or else the table name) and `models`, every model with a personal column or a `@PersonalData.Model` declaration, sorted by model id. A model has its `table`, `connection`, `accessResource` and `tenant` (a tenant model) from its `ModelEntry`, its `erase` (`blank` unless declared `delete`), `retention` and `purpose`, and its `columns` sorted by name with `category`, `retention` and `purpose`. A category the build could not read is `?`. When two packages declare the same key (the subject, the model or one column), the later fragment wins, which is the app over its dependencies. `manifestHash` names the manifest the map was made from. `dataMapMarkdown(map)` renders it as Markdown: the data subjects, then one section per model with its facts and a column table.

```ts sample title="src/checks/data-map.ts"
import { dataMap, dataMapMarkdown, readManifest } from '@spinajs/manifest';

async function main(): Promise<void> {
  const map = dataMap(await readManifest('app.manifest.json'));
  console.log(dataMapMarkdown(map));
}

void main();
```

An option is recorded only when the source states it as a literal. `mergeFragments` lists the entries of the dependencies first, then the app's. A fragment has the section only when its package declares personal data, so the manifest of an app without `@spinajs/privacy` is unchanged, hash included, and `manifestVersion` stays 2.

## AI tool facts

`aiTools` lists the operations a package marks as tools for AI agents, one `AiToolEntry` per tool:

| Field | Says |
|---|---|
| `name` | The name an agent calls the tool by |
| `target` | What the tool runs. `kind: 'route'` with `controller`, `handler` and `route`, the id of the route, `GET /invoices/:id`, as `routeKey` gives it. `kind: 'service'` with `className` and `member`. `kind: 'function'` with `export`, the name the function is exported under, when it is |
| `effect` | `read` or `write` |
| `origin` | `trusted` or `untrusted`: where the result of the tool comes from, as the mark states it. `untrusted` when the mark states none |
| `access` | `{ permissions, resource?, domain? }`, where any one permission allows the call, or `{ public: reason }`. Absent when the mark states none |
| `inputSchema`, `outputSchema` | A `$id` in `schemas`. Absent when the mark states none; a route tool has the schemas of its route |
| `description`, `title` | The texts of the mark |
| `source` | The place of the mark |

No step of the compiler writes the section. A [compiler plugin](../compiler/06-compiler-plugins.md#sections) that declares `writes: ['aiTools']` does, so a fragment has it only when such a plugin ran and its package marks a tool. `@spinajs/ai-tools` ships that plugin, see [The compiler plugin](../ai-tools/06-compiler-plugin.md). The manifest of any other app is unchanged, hash included. `mergeFragments` lists the tools of the dependencies first, then the app's. `manifest:diff` compares the section (see [AI tools](diff-and-ci.md#ai-tools)).

A tool is not an entry point of `authz` or `tenancy`. A check that starts at an entry point, such as the flow findings of `authz`, does not start at a service or function tool. A route tool is covered through its route when the manifest lists its controller in `controllers`: such a route is an entry point. A route of a controller in `controllerBases`, such as the opt-in `TenantsAdmin` of `@spinajs/tenancy-http`, is **not** an entry point, so a check of that kind does not cover a tool on it.

## Models (schema v2)

`models[].columns[].sql` (`ColumnSqlSpec`) is the column's type family plus what `@Column` states (length, precision,
scale, default, unique, autoIncrement, version). `inferred: true` marks a family taken from the TypeScript type
because `@Column` did not state one (or is absent); the other members are never inferred. `enum` is never inferred.
`relations[]` carry `foreignKey`, `primaryKey` and, for many-to-many, `junction { model, sourceKey, targetKey }`. A key
that defaults to a primary key is left out: it is the primary key of the target (`belongsTo`) or of the owner
(`hasMany`, `hasManyToMany`). `indexes`, `version` (the `@Version` column) and `exhaustive` are optional.

`diffManifest` has a `models` section keyed `<connection>:<table>` over the union of the models on that table. A
removed table or column, a column made NOT NULL, an explicit family change, or a smaller length, precision or scale
is breaking.

## SQL queries

`sqlQueries[]` (`ModelSqlQuery`) lists every `sql` template of `@spinajs/orm` in the package: `text` with one `?` per
interpolation, `placeholders`, `dynamic` (it interpolates a fragment or `sql.raw`), the declared row of `sql<R>` as
`declaredRow` and `declaredColumns`, `lists` (interpolations bound to an array) and `connection` when the template is
passed straight to `executeSql(…, { connection })`. Merged ids are `<package>:<file>:<line>:<col>`. The section is
omitted when no package has a template.

## Route pagination

A route whose reply is the `@spinajs/http` `Page<T>` or `CursorPage<T>` (see [Paginated replies](../http/10-responses.md#paginated-replies)) carries `pagination`. Every other route has no such key, so a manifest of an app without paginated routes is byte for byte what it was before the field existed, hash included. `manifestVersion` stays 2.

```ts
interface PaginationParam { arg: string; path: string[] }

interface RoutePagination {
  kind: 'offset' | 'cursor';     // Page<T> or CursorPage<T>
  item: TypeRef;                 // one item, `UserDto`, with its schema
  param?: PaginationParam;       // page, or cursor / after
  size?: PaginationParam;        // pageSize, perPage or limit
  firstPage?: number;            // offset only: 0 when the page schema says minimum: 0, else 1
}
// RouteEntry.pagination?: RoutePagination
```

`arg` is the route argument's `ParamEntry.name`, the name in code, not the wire key: a client reads how the value travels from that entry's `wire`. `path` is `[]` for a `@Query()` value argument (`?page=2`) and the property inside the argument otherwise: `{ arg: 'query', path: ['page'] }` for `@Query() query: PageQuery`, which travels as JSON under `query`, or for `@QueryField() query: PageQuery`, the whole query. Without a page parameter, `param` and `firstPage` are absent, and `spinajs doctor` warns with `HTTP007`.

The reply schema is unchanged by the field: `returnType` still names the derived page schema (`Page_UserDto`). `item` adds a reference to the item schema, so a client can type `items` without unwrapping the page schema. An anonymous item gets a schema of its own, `<Controller>_<handler>_Item`.

A route a controller inherits records its pagination as the subclass sees it, as `returnType` does: a generic `BaseCrud<T>` whose `list` returns `Page<T>` records `item: ArticleDto` on `ArticlesController extends BaseCrud<ArticleDto>`. A subclass that redeclares the route with its own verb decorator takes the pagination of its own return type, or none.

`generate:openapi` and `generate:client` ignore the field. `manifest:diff` reports a route that loses it, changes `kind`, loses `param` or moves `firstPage` as breaking (see [Pagination](diff-and-ci.md#pagination)).

## Middlewares and idempotency

A controller's or route's `middlewares` are listed in source order; the runtime applies decorators bottom-up, so it mounts one list in reverse. `options` are the literal arguments of `@Middleware(Type, ...options)`, the constructor options. A decorator that mounts its own middleware (`@Accepts`, `@BotCheck`, `@Idempotent`, ...) records `decoratorArgs`, its own literal arguments, which need not be the constructor options (`@Consumes('a', 'b')` passes `[['a', 'b']]`, `@Idempotent` fills in defaults). Either field is omitted when an argument is not a plain JSON literal in the source.

A route behind `@Idempotent` of `@spinajs/http` also carries `idempotency: { required }`, read from its
`IdempotencyMiddleware` entry. `required` is the decorator's literal `required` option. It is `false` when the option is
absent or the argument is not a literal; the compiler then reports the argument as `CMP001`. An inherited route keeps
its base's value unless the subclass redeclares the method with its own `@Idempotent`. Every other route has no such
key, so `@Idempotent` changes nothing in the manifest of an app that does not use it, hash included. Generators read this field; they do not search `middlewares`.

## Build settings

The build records the `@spinajs/compiler` version that produced it as `compilerVersion`, which the hash leaves out like `generatedAt`, so upgrading the compiler alone does not change the hash. `manifest:diff` warns when base and head record different versions (see [Inherited routes and compiler upgrades](diff-and-ci.md#inherited-routes-and-compiler-upgrades)).

The build records the `http.routes.middlewares` of its configuration as `globalRouteMiddlewares`, one `{ type }` per entry in config order, a class entry by its name with `fromClass: true`, an entry that passes options with `withOptions: true` (omitted when there are none). The values of the options are never recorded: config values can hold secrets or objects that do not serialize. The runtime still reads the configuration it boots with; the field documents what every route gets before its controller's and its own middlewares (a global whose type the controller or route also declares is left out there), and lets `spinajs doctor` check the names without `--config` (`CFG004`, which skips class entries). It is part of the manifest hash.

The build records `isolation`, `column` and `rls` of `tenancy.orm` in its configuration as `tenancyDefaults` (omitted when the configuration sets none of them; a value of another type is left out). The values are recorded as the build's configuration holds them, before the coercion of the runtime's configuration schema, so a string `"true"` for `rls` is left out. They are what a tenant model gets where its `@Tenant(options)` says nothing, and `spinajs doctor` uses them without `--config` (TEN002, TEN003, TEN006, TEN007, TEN013, TEN014); with `--config` it reads the configuration instead. The runtime ignores the field. It is part of the manifest hash.

A build with `--no-schemas` records `schemaDerivation: false`. Its socket contracts then have no payload schemas, so a boot in `require` fails naming them and `prefer` logs one warning; see [the contract table](../http-socket/02-controllers.md). `off` and a manifest without the field stay silent.

## Related

- [Tools over a manifest](03-tools-over-a-manifest.md): functions that read these sections.
- [Manifest diff and CI](diff-and-ci.md): which changes of them are breaking.
- [Extracted sections](../compiler/02-extracted-sections.md): which source code fills them.
