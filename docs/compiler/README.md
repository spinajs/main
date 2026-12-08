# `@spinajs/compiler`

Build-time analyzer. It reads a package's TypeScript source through its `tsconfig`, finds what the framework would otherwise discover at runtime (services, routes, models, commands and so on) and writes it down as a manifest. It never executes user code and never boots the DI container.

Two entry points:

- `analyzePackage` turns one package into a `ManifestFragment`.
- `buildAppManifest` analyzes the application, collects the fragments its dependencies ship, and merges everything into `app.manifest.json`.

The manifest types, the JSON Schema, `mergeFragments` and `hashManifest` live in [`@spinajs/manifest`](../manifest/README.md). This package only produces data in that shape.

## Install

```sh
npm install --save-dev @spinajs/compiler
```

## `analyzePackage`

```text
analyzePackage({ tsconfig, packageRoot, schemaDerivation?, effectiveDirs?, defaultDirs?, requireAppDirs? }): Promise<ManifestFragment>
```

| Option | Meaning |
| --- | --- |
| `tsconfig` | Path to the `tsconfig` that lists the package sources. Files under its `rootDir` (default: the `tsconfig` folder) that are not declaration files are analyzed. |
| `packageRoot` | Folder with the package's `package.json`. Every `source.file` in the result is relative to it, with forward slashes. |
| `schemaDerivation` | `false` records types as text only, with no JSON Schema derived from them, as `spinajs build --no-schemas` does. Default `true`. |
| `effectiveDirs` | The app's `system.dirs` by key, as plain data. A controller, socket controller, schedule, command, migration or workflow that a scan of them does not bring in gets `mountedBy: 'di'`, and the files such a scan imports that no loaded entry brings in go to `scanFiles` (none for workflows: the runtime always scans their dirs); see [The app's own classes](../manifest/README.md#the-apps-own-classes). Omitted, nothing is marked. The analyzer never evaluates config: `spinajs build` reads these from the booted `Configuration`. |
| `defaultDirs` | Dirs that apply while a key of `effectiveDirs` is empty. They filter their section but prove nothing about the config. |
| `runAppRoot` | `<appBaseDir>/<app>`. The runtime adds a dir under it for every key, so `CMP008` skips those. |
| `requireAppDirs` | Throw `NoAppDirs` before anything is written when the app has a class in one of the six sections and no dir of `effectiveDirs` maps into the app. Otherwise that means the app declares none, and every class is marked. |

The fragment's `package` member comes from `package.json` and the `tsconfig`:

| Member | Source |
| --- | --- |
| `name`, `version` | `package.json` |
| `entry` | `package.json#main` without a leading `./`, default `lib/index.js` |
| `outDir` | `compilerOptions.outDir` relative to `packageRoot`, default `lib` |

### Determinism

The same sources always give the same fragment. Source files are visited in path order, each section is sorted by `source.file`, then `source.line`, then `source.col`, and diagnostics are sorted the same way (those without a source come first). Services found in several files are merged when `id`, `lifetime` and `condition` all match; their `registeredAs` lists are united.

## `buildAppManifest`

```text
buildAppManifest({ tsconfig, appRoot, out?, schemaDerivation?, effectiveDirs?, defaultDirs?, requireAppDirs? }): Promise<{ manifest, written }>
```

1. Analyzes the application with `analyzePackage`, passing `effectiveDirs`, `defaultDirs` and `requireAppDirs` on.
2. Finds the fragment of every package in the app's installed dependency closure.
3. Reads and validates each fragment, then calls `mergeFragments`. Dependencies come first, the application last, so the application wins where the last registration wins at runtime.
4. Computes `hash` with `hashManifest` and writes the file. `out` defaults to `<appRoot>/app.manifest.json`.

The written manifest is not checked against the manifest JSON Schema: `spinajs build` does that after the call, and the boot skips the check for a manifest whose hash matches. A script that calls `buildAppManifest` itself should call `validateManifest` (`@spinajs/manifest`) on the result, or boot with `SPINAJS_MANIFEST_VALIDATE=1`.

`manifest.app.outDir` and each `manifest.packages[].outDir` are the compiled output folders (`compilerOptions.outDir` of the respective `tsconfig`, relative to its package root). `packages[].fragment` is relative to `app.root` with forward slashes: `node_modules/<name>/<spinajs.manifest>` when the package is installed under the app, the relative real path when it is found elsewhere. `app.root` itself is absolute but excluded from `hash`, so the hash is the same on every machine and checkout. `generatedAt` is the only other member that differs between two runs on the same sources; it is excluded from `hash`.

## The fragment contract

A package that wants to take part in an app manifest ships its fragment and points to it from `package.json`:

```json
{
  "name": "my-package",
  "version": "1.0.0",
  "main": "lib/index.js",
  "spinajs": { "manifest": "lib/manifest.fragment.json" }
}
```

The fragment lookup finds each dependency's `package.json` (in the app's or an ancestor `node_modules`, so hoisted workspace installs and packages whose `exports` hide `package.json` work; Node resolution is the fallback), reads `spinajs.manifest` and returns `{ name, version, entry, fragment }` with an absolute `fragment` path. A dependency without the field, or whose fragment file does not exist, is skipped silently.

The packages considered are the app's installed dependency closure: `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies` of the app, then `dependencies`, `optionalDependencies` and `peerDependencies` of each package found, transitively. A package without a fragment is walked through, since it can depend on one that has a fragment. Each dependency resolves from the real directory of the package that declares it, as Node resolves it. One that is not installed (an optional or peer dependency) is skipped, and a cycle ends at a package already visited. Each package found is then located from the app root, so the list matches what the runtime and the config walk see: a package installed only inside another package's `node_modules` is left out. The result is sorted by name. A dependency's own `devDependencies` are never followed. The manifest may list more than a given install holds (a pruned production install lacks the devDependencies); the runtime skips a listed package that is not installed.

## What is extracted

| Section | Recognized source | Notes |
| --- | --- | --- |
| `services` | `@Injectable()` classes; `DI.register(X).as(...)`, `.asSelf()`, `.singleInstance()` chains | Records `registeredAs`, lifetime, `async` (`AsyncService`), `bootstrapper`, `@Inject` constructor tokens, injected properties, and `DI.resolve(...)` calls inside methods. |
| `values` | `.asValue(...)`, `.asMapValue(...)` on a register chain; `registerConfigurationSchema` calls | Token and, for maps, the map key. |
| `controllers`, routes, params | Classes extending `BaseController`; `@BasePath`; `@Get`, `@Post`, `@Put`, `@Patch`, `@Del`, `@Head`; parameter decorators such as `@Query`, `@Body`, `@Param`, `@Header`, `@File`, `@Form`, `@Cookie`, `@PKey`, `@Uuid` | Policies (`@Policy`), middlewares, `@Access`, `@AllowAnonymous` and `@Public` (from `@spinajs/http`, resolved to that package, the reason recorded as `public`) are recorded at class and route level. A middleware is `@Middleware(Type, ...options)` or a decorator that mounts one, recorded as the class it mounts, with the decorator's literal arguments as `decoratorArgs`: `@Accepts`, `@BotCheck`, `@Idempotent`, `@Deprecated`, `@Consumes`, `@NoCompression`, `@RateLimit`, `@Deadline` and `@SlowThreshold` of `@spinajs/http`, `@Unscoped` of `@spinajs/authz-http`, `@IpThrottle` of `@spinajs/authn-http` and `@TenantRoute`, `@NoTenant`, `@AllTenants` of `@spinajs/tenancy-http` (`FACTORY_MIDDLEWARES`), each only when it resolves to that package. `@Access(…, { fields: 'filter' })` and `'filter-rows'` are recorded as the `AuthzFieldsMiddleware` they mount, which marks the reply redactable for OpenAPI and every other reader of the manifest; so is a `fields` the build cannot read (a call; a `let` or `var`, which may be reassigned before the decorator runs; options it cannot follow to an object literal; a spread or a computed key it cannot read, written after the last `fields`), because a redacted reply must not be documented or cached as unredacted, and such a route gets a `CMP001` note. Options in a `const`, a shorthand `{ fields }` of a `const`, `satisfies`, `as`, `!`, `<T>` and `Object.freeze` are read. The return type is unwrapped from `Promise` and the transparent response wrappers. JSDoc tags (`@summary`, `@description`, `@tags`, `@deprecated`, `@response`) fill `doc`; `@Deprecated()` of `@spinajs/http` on the route or its class sets `doc.deprecated` too. `fullPath` is the path `@spinajs/http` serves (`routeFullPath`, without `http.controllers.route.prefix`), `mountPath` the effective base, and each parameter's `wire` says how a client sends it (see below). |
| `socketControllers` | `@SocketController`, `@Command`, `@OnEvent`, `@Payload` (with its schema), `@SocketPolicy`, `@SocketPolicyGroup`, `@SocketAccess`, `@UseSocketMiddleware` | Command options (`idempotent`, `ordered`, `timeoutMs`) are kept when literal. `@SocketPolicyGroup([{ Type, Options }, …])` is one group in `policies`, each member with its own options; an empty group is none, as at runtime. `@Payload(schema)` records the schema under its own `$id` as `payloadSchema`, which the runtime validates instead of the derived one. `@UseSocketMiddleware(Type, ...options)` gives `middlewares` on the controller and on a command (the runtime mounts none on an event); a subclass has its bases' class middlewares before its own. `@SocketAccess` is recorded as the group `@spinajs/http-socket` mounts: `SocketAccessPolicy` with the scope `class` or `handler`, then its `also` policies; its `unfilteredInput` reason reaches the entry point in `authz.entryPoints`, read through constants and `as const`; a reason the compiler cannot read, such as a call, is kept as its source text, because the payload still skips the filter. The options themselves are followed as the `fields` options are (a `const`, a spread, a quoted key); options that may set `unfilteredInput` but that the compiler cannot read, such as a call, are recorded with their source text as the reason and get a `CMP001` note. `@Access` has no `unfilteredInput` option, so its options never give one. A socket event records the options of its own `@SocketAccess` (`allowAnonymous`, `resource`, `unfilteredInput`) in `authz.entryPoints` as a command does. A command's `@SocketAccess(…, { fields })` is recorded as its `fields` (`'filter'` or `'filter-rows'`), which types the result `Redacted<T>` in the generated client and redacts the reply in AsyncAPI; a `fields` the build cannot read is recorded as `'filter'`, read as the `fields` of `@Access` is, and gets a `CMP001` note. A class-level `@SocketAccess(…, { fields })` is read the same way into the controller's `fields`; the generators apply it to each command without its own `access`, as `@spinajs/http-socket` does, and an inherited controller takes it with the class access, from the nearest base that has one. A fragment built by an older compiler has no class `fields`, and no diagnostic says so: a subclass of such a base is then typed `T` although the server filters it, until that package is rebuilt. A command redeclared with `@Command()` alone keeps the base handler's `@SocketAccess` and `@SocketPolicy`, as the run time does. |
| `socketContracts` | `const X = defineContract<T>()` with a type argument describing `commands` (payload and result tuples), `events` and `clientEvents` | Payload and result types are recorded as type references. `defineContract` is the function of `@spinajs/http-socket-common`, also imported through `@spinajs/http-socket`, under an alias or as a namespace member; an application's own function of that name declares no contract. |
| `configModules` | `registerConfigurationSchema` and the at-import variant with a literal schema | Needs `$id` and `$configurationModule` on the schema. A part the compiler cannot read, such as a subschema built by a call, is left out and the schema is marked `x-explicit: 'partial'`. `defaultsFile` is set when `src/config/<module>.ts` exists. |
| `configUsages` | `@Config('a.b')`, `@AutoinjectService('a.b')`, `@AutoinjectNamedService('a.b', Type)` or `@AutoinjectNamedServices('a.b', Type, options)` on a property; `.get('a.b')` on a configuration object, with a literal path | One entry per use. |
| `models` | `@Model`, `@Connection`, `@AccessResource`; `@Primary`, `@BelongsTo`, `@ForwardBelongsTo`, `@HasMany`, `@HasManyToMany` | Columns are class fields; `@Virtual`, `@Query` and `@Ignore` fields are skipped. |
| `migrations` | `@Migration(connection, { Env })` | `env` is always a list. |
| `schedules` | `@Schedule(name, options)` | |
| `commands` | Classes extending `CliCommand` with `@Command`, `@Option` and `@Argument` | Name is the first word of the command string. |
| `queueMessages` | `@Job`, `@Event` classes | `kind` is `job` or `event`; the payload is the class type. |
| `workflows` | `@Workflow(name, { version })` classes | `version` defaults to 1. `signals` lists the names of the `ctx.waitForEvent` calls in `run()` with their `permission`, once per name and permission; literals and constants count, and a name that cannot be evaluated is recorded as `'*'`. Omitted when the package has no workflow. Listed by `system.dirs.workflows` like schedules: in an app build a class outside those dirs is `mountedBy: 'di'` with `CMP006`; a package's fragment lists only what its declared dirs hold. |
| `sqlQueries` | `sql` tagged templates whose tag resolves to `@spinajs/orm` | `text` with one `?` per interpolation, `dynamic` when a fragment or `sql.raw` is interpolated, the declared row of `sql<R>`, list interpolations and the `executeSql(…, { connection })` connection. Omitted when the package has no template. |
| `tenancy`, `ModelEntry.tenant` | `@Tenant(options)` and literal `registerTenantModel(Model, options)` of `@spinajs/tenancy-orm`; `@TenantRoute()`, `@NoTenant()` and `@AllTenants(reason)` of `@spinajs/tenancy-http` on a route or its controller; the `tenancy` option of `@Job` and of `@Schedule`; `.acrossTenants(reason)` of `@spinajs/tenancy-orm` on a query builder and `runAcrossTenants(reason, fn)` of `@spinajs/tenancy`; `// spinajs-tenancy-ignore TENxxx: <reason>` comments | A decorator, function or method of the tenancy packages counts only when it resolves to that package, under an import alias too, so an application's own `@NoTenant` or `acrossTenants` method is not recorded. A model takes the tenant of its nearest tenant base class, also from a dependency's fragment. The first `@Tenant` or `registerTenantModel` of a class wins; a registration of a class of the package that is no model writes no row, one of a dependency's model writes a row for that model. A route takes the nearest decorator on its method, looking up the base classes, else the nearest on a class of its controller's chain. Every entry point of the package is listed; one that declares nothing is `none`, because a package is analysed without the application's configuration (the app build turns an undeclared route into `required` when `http.routes.middlewares` holds `TenantMiddleware`). A reason is recorded only when it is a string literal written in place; otherwise the member is absent. The section is omitted when the package declares none of this. See [Tenancy facts](../manifest/README.md#tenancy-facts). |

A framework base class is matched by the package that declares it, as the runtime tells these classes apart by the class itself (`instanceof`), not by its name: `BaseController` of `@spinajs/http`, `BaseSocketController` of `@spinajs/http-socket`, `CliCommand` of `@spinajs/cli`, `AsyncService` and `Bootstrapper` of `@spinajs/di`, `QueueJob` of `@spinajs/queue`. A class that extends only an application's own class of one of these names is none of them: it is a controller only through its own route decorators, never a command, a socket controller base or a queue job entry point, its service entry has `async` and `bootstrapper` false, and its `bootstrap()` config reads are not recorded.

A concrete controller's entry also holds the routes it inherits from base classes of the same package, before its own, in the order the runtime serves them; a redeclared method keeps its inherited place. They are mounted under the subclass's `@BasePath`, or the nearest inherited one, so a subclass without its own `@BasePath` is recorded at the path it is served at. Class guards are merged as the runtime merges them: an own `@Access` replaces the inherited one, `@Policy` and middlewares add up, except that an own `@Idempotent` takes the place of the inherited one. The argument and response types are the ones the subclass binds (`BaseCrud<ArticleDto>` records `ArticleDto`), while `kind`, `wire` and `runtimeType.ref` stay what the declaring class recorded. `bases` lists the ancestor entries, nearest first, and `inheritedFrom` on a route names the entry that declared it. `controllerBases` keeps the base's own entry, which also holds an abstract class that declares only `@BasePath` or class guards.

A base declared in a dependency is read from that dependency's manifest fragment, because its `.d.ts` has no decorators left: the routes, guards, `kind`, `wire` and `runtimeType.ref` come from the fragment's entry, and the types from the declaration files as the subclass binds them. The entry is found by class name, and by module path when the fragment has two classes of that name. A class of the dependency without an entry is walked through. A dependency that ships no readable fragment contributes nothing and is reported as `CMP009`. The access-resource type and the tenant of a dependency's model, and the id of a socket contract it exports, come from the same fragment under the same rule: a fragment that does not validate, or was written for another manifest version, supplies none of them.

A socket controller's entry holds the commands, events and `@FromDI()` arguments it inherits, from a base in the package or in a dependency, after its own, as the runtime merges them: an own command with the same method, or an own event with the same name, wins. Payload and result types are the ones the subclass binds, while the payload's `ref` stays what the declaring class recorded. `bases` lists the ancestor entries and `inheritedFrom` names the entry that declared a command or event. An abstract or undecorated base, and any entry with `bases`, records the method (`handler`) of each event and the index of the `@Payload` argument (`payloadIndex`) of each command and event, which is how a subclass re-types a base read from a fragment. A command or event inherited from a fragment built before these fields were recorded keeps the payload type its package recorded, and only its result is re-typed. A concrete socket controller that inherits nothing records neither field, so a manifest without socket inheritance keeps its hash; the limit is that a subclass in another package keeps that controller's payload types (its results are still re-typed). This matters only for a generic concrete controller, or for a handler redeclared without decorators.

### Conditions

A service, value or controller that is registered conditionally carries a `condition`. A registration guarded by a `@Config` property or a `config.get(...)` check becomes `{ kind: 'config', path, expected? }`. Anything the analyzer cannot decide (loops, arbitrary expressions, registration inside `bootstrap()` without a guard) becomes `{ kind: 'dynamic', reason }` with a `CMP003` diagnostic. Such entries are kept, never dropped.

A `when` option (`@Injectable(T, { when })`, `DI.register(X).as(T, { when })`) does not make an entry conditional: the class is registered and resolved everywhere, and only `Array.ofType(T).for(context)` filters it at run time.

### Route paths and wire format

`fullPath` is the request path the route answers at: `servedPath(routeFullPath(mountPath, path, handler))`. `routeFullPath` is the function `@spinajs/http` mounts routes with: a bare or empty route path falls back to the handler name (`@Get()` on `list()` under `users` is `/users/list`), `@Get('/')` is the base itself, and parts are joined as written, so a leading slash gives `//`. `servedPath` strips trailing slashes, as the router does when it matches a route: `@BasePath('/')` + `@Get('/')` is mounted as `//` but answers at `/` (a request for `//` is a 404), so its `fullPath` is `/`. `mountPath` is the `@BasePath` value, the lower-cased class name without one, or the default of a configured base path without its outer slashes. With `http.controllers.route.prefix`, the path is `servedPath(withRoutePrefix(prefix, fullPath))`.

`kind` is the `ParameterType` the runtime registers the argument under: `@AsModel` is `AsDbModel` and `@FromModel` is `FromDbModel` (orm-http), `@FromXml` is `FromXmlRouteArgs`, `@Req`/`@Res` are `ArgAsRequest`/`ArgAsResponse`, `@RequestStream` is `RequestStreamArg`, `@ContentDigest` is `ContentDigestArg` (`required` only with `{ required: true }`: without the header the argument is an empty map), and `@PKey(X)`/`@Uuid(X)` record `X` (`FromParams` without it). `@Cookie()` records the `{ type: 'string' }` schema it registers. An argument with `@Type(X)` of `@spinajs/http` is described by `X`: the instances of a class, or the primitive of `Number`, `String`, `Boolean` and `BigInt`; `@Type(Array.ofType(X))` keeps the declared type.

`wire` follows the route-arg that binds the parameter. "Scalar" is a type of one primitive family (string, number, boolean, bigint, their literals and enums; `null`/`undefined` ignored), luxon `DateTime`, or a built-in constructor other than `Object`/`Array`; anything else is parsed with `JSON.parse` by the server. A built-in constructor such as `Date` is not converted at all: `@Query() since: Date` hands the handler the string as sent (no `format` is recorded, the server applies none), so type it as `string` or luxon `DateTime` to say what it is.

| Decorator | `in` | `name` | `shape` |
| --- | --- | --- | --- |
| `@Query()` | `query` | parameter name | `value` when scalar, else `json` |
| `@QueryField()` | `query` | | `whole` (flat keys, string values) |
| `@Param()`, `@PKey()`, `@Uuid()` | `path` (`@PKey(ParameterType.X)`: that location) | parameter name; `_name` is recorded as `name` when only `:name` is in the path (`FromParams` falls back to it) | `value` when scalar, else `json` |
| `@ParamField()` | `path` | | `whole` |
| `@Header(key?)` | `header` | `key`, else the parameter name, lower-cased | `value` when scalar, else `json` |
| `@HeadersField()` | `header` | | `whole` |
| `@Cookie()` | `cookie` | parameter name | `value` when scalar, else `json` |
| `@Body()`, the only `FromBody` argument of the route, not scalar | `body` | | `whole` |
| `@Body()`, one of several `FromBody` arguments (`@PKey`/`@Uuid(ParameterType.FromBody)` count too), or scalar | `body` | parameter name | `field` (`body[name]`) |
| `@BodyField()`, `@RawBody()`, `@FromXml()`, `@RequestStream()` | `body` | | `whole` |
| `@ContentDigest()` | `header` | `content-digest` | `value` |
| `@File()`, `@CsvFile()`, `@JsonFile()` | `multipart` | parameter name | `value`; array type: `multiple: true` |
| `@Files()` | `multipart` | parameter name | `value`, `multiple: true` |
| `@FormField()` | `multipart` | parameter name | array type: `value`, `multiple: true`; else `value` when scalar, `json` otherwise |
| `@Form()` | `multipart` | | `whole` |
| orm-http `@FromModel({ paramType?, paramField? })` | `path`, or `paramType` | `paramField`, else the parameter name | `value` (`field` in the body) |
| orm-http `@AsModel(field?, type?)` | `body`, or `type` | `field`, else the parameter name | body: `whole` when it is the only one and has no `field`, else `field`; elsewhere `json` |
| `@FromDI()`, `@Req()`, `@Res()`, `@Ip()`, `@RequestId()`, `@UserAgent()`, `@Referer()`, `@AcceptType()`, `@Model()` | `none` | | `whole` |

### Runtime types

Every decorated route argument, socket `@Payload` and `@FromDI()` types, and `@Autoinject()` / `@LazyInject()` properties that name no type carry a `ref`: what the runtime reads where `emitDecoratorMetadata` would have recorded a value, so an app that boots from a manifest can be built without decorator metadata. It works on the checked type, not on the annotation, so it differs from the metadata in the cases listed under the table. Return types, model columns and contract types carry none.

| Declared type | `ref` |
| --- | --- |
| `number`, `string`, `boolean` (literals, literal unions and enums included), `bigint`, `symbol` | `{ package: 'global', file: '', export: 'Number' }` and so on |
| An array or tuple | the global `Array` |
| A global class or constructor (`Date`, `Map`, `Uint8Array`, `Buffer`) | that global |
| An exported class of the package | `{ package, file: 'src/x.ts', export }` |
| An exported class of a dependency that ships a manifest fragment | `{ package, file: 'lib/x.js', export }` (the JavaScript next to its declaration file) |
| A function type | the global `Function` |
| An interface, a type literal, `any`, `unknown`, a union of different types | the global `Object` |
| The static side of a class (`typeof Foo`) | the global `Object` |
| A global no runtime provides on Node (`HTMLElement`, `declare global { class X {} }`), a `declare class` | the global `Object` |
| `null`, `undefined`, `void` | none |

Where `ref` and the metadata differ, because the checked type knows more than the annotation:

| Declared | `ref` | Metadata |
| --- | --- | --- |
| `import type { Dto }`, then `dto: Dto` | the class, which the runtime imports | `Object` |
| A parameter with no annotation (`page = 5`) | `Number` | `Object` |
| An interface with a call signature | `Function` | `Object` |
| `declare global { class X {} }` that a polyfill provides at runtime | `Object` | `X` |
| `@Autoinject(Plugin) byName: ByName`, with `type ByName = Map<string, Plugin>` | `array: true` in `classProperties`, the map | `Object`, one instance |
| `@Autoinject(Plugin) all: Plugins \| null`, with `type Plugins = Plugin[]` | `array: true` in `classProperties`, the list | `Object`, one instance |

A class without a `ref` is reported as `TYP001` (not exported) or `TYP002` (declared in a package without a manifest fragment, or in an ambient module such as `node:async_hooks`). An enum records `Number` or `String`, as the metadata does, not the enum object.

A parameter under a decorator the compiler does not know (`@Filter`, `@CurrentUser`, an app's own `Parameter()`) is recorded with `kind: 'Decorated'` and `wire: { in: 'none', shape: 'whole' }`: it has a type, and generators and request validation skip it. Socket `@FromDI()` types are in `socketControllers[].diArgs`, by handler and index, hooks included.

An abstract controller, or one that `declaredDirsOnly` leaves out, goes to `controllerBases`: nothing mounts it. The runtime finds an inherited route on the subclass's own entry, and searches `controllerBases` only for a manifest built before inherited routes were recorded there. `socketControllerBases` does the same for socket controllers, and also holds an undecorated class that declares handlers.

A class without a `ref` records why in `refProblem`, which the runtime puts in its error. For the kinds that never read the type (`@Req`, `@Res`, `@Ip`, `@RequestId`, `@UserAgent`, `@Referer`, `@RawBody`, `@AcceptType`, `@RequestStream`, `@ContentDigest`), and for an argument whose type `@Type(X)` sets, it records `Object` instead: the runtime never asks the manifest for that type.

A package built with `emitDecoratorMetadata: false` also gets `classProperties`: one entry per class with a decorated property, whatever the class is, keyed by `id` (`<package>:<class>`). Each `@Autoinject`, `@LazyInject`, `@AutoinjectService`, `@HasMany`, `@HasManyToMany`, `@Virtual` or `@JunctionTable` property has `array`, decided from what the type resolves to, so an alias and `readonly T[]` count, and, when the decorator names no type, the declared type as `tokenRef`. A property under any other decorator, other than the ones that inject by their own arguments (`@Logger`, `@Config`, `@FileSystem`, `@AutoinjectNamedService`, `@AutoinjectNamedServices`), has `array` alone, because the decorator may wrap `@Autoinject(X)`; a row without `tokenRef` imports nothing. A package built with metadata has none: the runtime imports every `tokenRef` at boot, and such a build would not read them. `services[].propertyInjects` records `tokenRef` too.

## Schema derivation

With `schemaDerivation` on (the default), every route parameter and response, socket payload and result, queue message and model column gets a JSON Schema (draft-07) derived from its TypeScript type. Named classes, interfaces and enums are hoisted under `spinajs/<package>/<Name>` and referenced by `$ref`; anonymous types are inlined. JSDoc tags on a property add constraints to its schema; see [DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md). These rules decide what is derived and how:

| Type | Schema |
| --- | --- |
| `@Req()`, `@Res()`, `@FromDI()` and file parameters | None. The framework supplies the value, so the parameter keeps only its type text. |
| `Promise<T>`, `Ok<T>` and the other transparent wrappers | The schema of `T`. A wrapper without a type argument (`Ok`, `Ok<any>`) is bare: type text only, no schema. A type alias of `Promise` unwraps the same way: `type AsyncOk<T> = Promise<Ok<T>>` to `T`, `type PromiseList<T> = Promise<T[]>` to `T[]`. So does a type alias of `ModelData` or `ModelDataWithRelationData`, generic or not: `type DataOf<T> = ModelData<T>` and `type UserData = ModelData<User>` to `User`, also through an alias of such an alias (a chain of up to 15 aliases); an alias that passes anything but its own type parameter (`type ListData<T> = ModelData<T[]>`) is not unwrapped. `Promise` is the global one and `ModelData` the `@spinajs/orm` alias: an application type named `Promise` or `ModelData` that is not an alias of them is described as itself. A nullable `ModelData<M> \| null`, or an alias of it, is `M` or `null` (`anyOf`). |
| A class extending the `@spinajs/http` `Response` | A response wrapper, matched by the declaring package: `Ok`, `NotFound` and the other reply classes of `@spinajs/http`, imported under any name, or subclassed with a fixed payload (`class UserReply extends Ok<User>`); a generic subclass (`class MyOk<T> extends Ok<T>`) is bare, like `Response`. A type alias unwraps to what it passes to the reply: `type MissingUser = NotFound<User>` to `User`, `type OkList<T> = Ok<T[]>` to `T[]`. An application class named `Ok`, `Json`, `NotFound` and so on that does not extend that `Response` is described as itself, like any other class. http's generic responses (`ForbiddenResponse<T>`, ...) unwrap to their first type argument, a non-generic one to its base class argument (`BufferResponse` to `Buffer`). `Response`, `Response<any>` and a route returning a union of responses (`Ok \| Unauthorized`) are bare; document those with `@response` tags. |
| A class | Its public data members. Private, protected and `#private` fields, methods and function-typed members are left out. |
| A model (a class extending `@spinajs/orm` `ModelBase`) | Its columns, closed with `additionalProperties: false`. The columns are the ones the manifest `models` section lists: public data members of the class and its bases below `ModelBase`, writable accessors included, get-only accessors and function-typed members left out. A relation (a relation decorator, or a `Relation`/`SingleRelation` type) is optional: `SingleRelation<M>` becomes a `$ref` to `M`, `Relation<M, O>` an array of it, a decorated member typed `M` a `$ref` to `M`. `@Hidden`, `@Virtual`, `@Query` and `@Ignore` members are left out. A model read from a declaration file (a dependency's model, such as `User` from `@spinajs/users`), or one extending such a class, derives to an open `{ type: 'object' }` with an `SCH001` info: declaration files carry no decorators, so a column list would publish its `@Hidden` columns. |
| A type built from a model's members (`Partial<M>`, `Pick<M, K>`, `Omit<M, K>`, `Readonly<M>`, `Required<M>`, `Partial<ModelData<M>>`, an interface extending `M`) | The model rules apply per member, by the class that declares it. A member of a model read from a declaration file makes the whole object an open `{ type: 'object' }` with an `SCH001` info. A member of an in-program model is published only when the model's own schema has it: `@Hidden`, computed and `ModelBase` members are left out, and relations keep their relation schema and are never required. A key-remapping mapped type (`` { [K in keyof M as `get${K}`]: M[K] } ``, `Uppercase` keys) follows the original member under its new name. When a value that depends on the key cannot be traced to the member it reads (a literal key union such as `{ [K in 'Id' \| 'Password']: M[K] }`), the whole object is an open `{ type: 'object' }` with an `SCH001` info. Known limits: `Record<keyof M, V>` publishes every member *name* of `M` (with values of type `V`), and an indexed type the checker has already resolved (`M['Password']`, `Record<'pw', M['Password']>`) is plain `string`, so no member origin is left to check. |
| `ModelData<M>`, `ModelDataWithRelationData<M>` | The schema of the model `M`, wherever the type appears, also behind a type alias (`type DataOf<T> = ModelData<T>`, `type UserData = ModelData<User>`). |
| `Date`, luxon `DateTime`, `bigint`, a `Decimal` from decimal.js or a `Big` from big.js | A string schema with the server-side type next to it in `x-spinajs-type`: `Date` and `DateTime` give `format: 'date-time'` with `'Date'` or `'DateTime'`, `bigint` gives `pattern: '^-?[0-9]+$'` with `'bigint'`, and a decimal gives `format: 'decimal'` with `'Decimal'`. The type is matched by its name and the file that declares it, so an app class named `Decimal` is derived as a class. Ajv, OpenAPI, AsyncAPI and the generated client drop `x-*` keys, so the key only informs tools that read the manifest. |
| A template literal type | `{ type: 'string' }`. When every placeholder is `${string}`, a `pattern` keeps the fixed text: `` `native:${string}` `` gives `^native:`, `` `${string}.json` `` gives `\.json$`. Other placeholders (`${number}`) give no pattern. `Uppercase<string>` and the other string mappings give a plain string. |
| A union or intersection alias | Inlined, unless it refers to itself. A recursive alias (`type Filter = { not: Filter } \| ...`) is hoisted under its name, so the recursion ends in a `$ref`. An optional (`arg?: Filter`) or nullable (`arg: Filter \| null`) self-reference closes the same way; `null` adds `anyOf: [{ $ref }, { type: 'null' }]`. |

## Diagnostics

Every diagnostic has a `code`, a `severity` (`error`, `warning`, `info`), a `message` and, when it points at code, a `source`.

| Code | Severity | Meaning |
| --- | --- | --- |
| `CMP001` | info | A decorator argument is not a literal, so the value is `undefined` in the manifest. For the `fields` option of `@Access`: the route is recorded as filtering and `AUTHZ008` does not check it. For the `fields` option of `@SocketAccess`: the command, or on a class the controller, is recorded with `fields: 'filter'`. For the `unfilteredInput` option of `@SocketAccess`: the entry point is recorded as skipping the input field filter, with the options' source text as the reason. For the options of an access resource registration: `AUTHZ012` does not compare that registration, and the type columns of its owner and relations are listed under `unread` in `authz.resources` (such a registration can get up to three notes at its options: the `AUTHZ012` one, the `unread` one when it has an owner or relations, and a generic one for a part that is no literal at all). For the `typeColumn` option of `@Owner` or `@Relation` and the `nullable` option of `@Parent`: the relation lists it under `unread`. |
| `CMP002` | info | A `@response` JSDoc tag could not be parsed. |
| `CMP003` | info | A registration has a dynamic condition. |
| `CMP004` | info | The HTTP status of a class that handles exceptions could not be determined: it is no `Response` of `@spinajs/http`, or the `_errorCode` of the nearest class that declares one is not a literal or an `HTTP_STATUS_CODE` member the build can read (for a dependency: in the JavaScript beside its declaration file); a `CodedHttpExceptionResponse` and its subclasses have none either: they answer with the status of the exception they are given. |
| `CMP005` | info / warning | A route argument read from one string (query key, url segment, header, cookie, form field) has a type converted by a custom `@Hydrator`, which receives the raw string. Its `wire.shape` is recorded as `value`; the hydrator decides the real format. As a warning: the key of a `token<T>(key)` constant cannot be read, and the manifest records `token:unresolved:<module>#<export>` instead ([Typed tokens](../di/16-typed-tokens.md#what-the-compiler-and-doctor-do-with-tokens)). |
| `CMP006` | warning | An app's class is not loaded from the manifest: by the rule of its section, a scan of its `effectiveDirs` does not bring it in. Its entry stays, with `mountedBy: 'di'`; it runs only if something registers it. The message names the class, the file and the dirs searched. |
| `CMP007` | error | `spinajs build` only: no configured `system.dirs` entry of any section maps to a source folder of the app. The build exits 1 and writes nothing; see [When no dir applies](../manifest/README.md#the-apps-own-classes). |
| `CMP008` | warning | A configured `system.dirs` entry inside the app has no source folder behind it, so it maps to nothing. Usually a dir computed from the wrong working directory. |
| `CMP009` | warning / info | A controller or socket controller extends a class from a package whose manifest fragment is missing or unreadable, so whatever routes or handlers that class declares are not in the manifest. A warning when the package ships a fragment this compiler cannot read (written by another compiler version, or not valid): rebuild or upgrade that package. Info when it ships none. |
| `CMP011` | info | A class extends a class with a framework base's name (`BaseController`, `AsyncService`, `CliCommand`, …) that another package or file declares, so it is not treated as that framework class: a vendored copy of the framework without its `package.json`, an ambient `declare module` shim, a renamed fork installed under the framework's name, or an application's own class of that name. |
| `CLI001` | warning | `spinajs build` only: the working directory is not the `tsconfig` folder, and `system.dirs` was computed from it. |
| `CLI002` | error | `spinajs build` only: the written manifest fails the manifest JSON Schema. The file is removed and the build exits 1. The boot does not check the schema of a manifest whose hash matches, so such a file must not stay. |
| `TYP001` | info | `runtime-type-not-exported`: a route argument, socket payload or injected property has a class type that is not exported, so the manifest records no `ref` for it. Without decorator metadata the runtime cannot load it; export the class. |
| `TYP002` | info | `runtime-type-not-importable`: the class is declared in a package without a manifest fragment (types from `@types/*`), or in an ambient module (`node:async_hooks`). Without decorator metadata the runtime cannot load it; pass the type to the decorator (`@Type(X)`, `@Autoinject(X)`). |
| `WF004` | warning | `Date.now()`, `new Date()` without arguments or `Math.random()` in the `run()` of a `@Workflow` class, outside the functions passed to `ctx.step` or `ctx.emit` (a step key is checked too): a replay sees another value. Use `ctx.now()` or `ctx.random()`. |
| `WF005` | warning | A `ctx.waitForEvent` in `run()` names a literal event with `#` or `*`, which `waitForEvent` refuses at runtime. The signal is left out of the manifest. |
| `WF006` | warning | The name or the `version` of a `@Workflow` decorator cannot be evaluated at build time. The class is left out of the manifest, since a guessed version would show as a duplicate (`WF001`) or as a wrong diff row. |
| `WF007` | error | The name or the `version` of a `@Workflow` decorator is one the workflow registry refuses when the application starts: a version that is no integer of at least 1, or a name that is empty, longer than 128 characters, padded with whitespace or holds control characters. The class is left out of the manifest. Only the `@Workflow` of `@spinajs/workflow` is checked, imported from it or through a package that re-exports it; a decorator of the same name that an application declares itself gets no `WF007` and is recorded as written. |
| `CFG010` | warning | A configuration schema is not a literal with `$id` and `$configurationModule`. Not reported only when the schema is a variable declared in a `.d.ts` of another package that ships a manifest fragment (`package.json#spinajs.manifest`), read through an import, a re-export or an imported namespace: that package's own build recorded it. Everything else still warns, including a variable declared in a `.d.ts` of this package and one of a package without a fragment. |
| `TEN016` | warning | A `registerTenantModel()` call of `@spinajs/tenancy-orm` whose first argument names no class (a loop variable, an array element, a call): the build cannot tell which model it makes a tenant model, so the manifest does not list it and no tenancy rule of `spinajs doctor` checks it. Call it once per class, with the class. |
| `AUTHZ012` | error | A class is registered twice as an access resource (`@AccessResource`, `registerAccessResource`) with different options. `@spinajs/authz-orm` refuses the second registration when the application starts. Registrations whose options the build cannot read in full are not compared, and get a `CMP001` note that says so: options it cannot follow to an object literal through `const` bindings (a call, a `declare const` without a value), options that read a `let` or `var` at any depth (it may be reassigned first) or a class, and options that hold a spread, a key or a value it cannot read. Options in a `const`, `satisfies`, `as` and `Object.freeze` are read. Every registration in the package's source whose options it reads is compared, also one in a branch or a function that does not run at start; registrations in different packages are not compared. |
| `AUTHZ013` | warning | `@Access` or `@Policy` on a socket controller or handler. `@spinajs/http-socket` mounts neither, so the manifest records no guard for it and the check never runs there; write `@SocketAccess` or `@SocketPolicy`. The other direction gets no warning: `@SocketPolicy` on an http route or controller is not recorded as a guard either (`@spinajs/http` never mounts it), and `spinajs doctor` reports the route (`HTTP002`) when nothing else guards it. The options of a socket entry point (`allowAnonymous`, `unfilteredInput`, `resource`) still come from the first of `@Access` and `@SocketAccess` in source order, so an `@Access` above a `@SocketAccess` can make the manifest stricter or looser than the run time (for example, an `@Access(…, { allowAnonymous: true })` above a strict `@SocketAccess` records anonymous access the server refuses). `AUTHZ013` marks that place, and the server's behaviour is unchanged: remove the `@Access`. |
| `SCH001` | warning / info | A type has no JSON Schema form and is emitted as `{}`: `any`, a function, `symbol`, `never`. Give the member a real type. `unknown`, `object` and an `any` index signature are `info`: the value is accepted as is, which suits an opaque value. A model read from a declaration file is `info` too (see the model row above), and so is a type parameter of a generic base controller, because each subclass that binds it records its own type. A type declared outside the package says where in the message (`declared in X`). |
| `SCH002` | warning | A type nests deeper than the depth limit (20) and the cut is emitted as `{}`. Usually a framework type reached through a member; a recursive alias no longer causes it. |
| `SCH003` | warning | An explicit `@Schema` differs from the schema derived from its class (reported by `spinajs doctor`). Align the schema and the class. Entries marked `x-explicit: partial` (see `SCH006`) are skipped. |
| `SCH004` | warning | A `@Schema` argument is a Standard Schema (an object with a `~standard` member, such as `z.object(...)`) whose JSON Schema the compiler cannot read. The compiler never runs the schema. For zod 4 or newer, export a literal JSON Schema from the DTO's file as `export const <Name>JsonSchema = { ... }` and the compiler publishes it like an explicit `@Schema` (the export must be a literal: `export const <Name>JsonSchema = z.toJSONSchema(...)` is `SCH006`, because the compiler never executes user code; an opt-in generator step that writes the literal is a planned follow-up). `zod/v4` and `zod/v4-mini` imports count as zod 4 whatever the package version. A Standard Schema defined in your own package is reported as a locally defined schema. Other libraries and zod 3 expose nothing to read. In every `SCH004` case the schema derived from the class is published, marked `x-explicit: 'partial'` (documentation only: manifest request validation and contract tests accept anything there, also where another schema references it), and request validation still runs the Standard Schema. |
| `SCH005` | warning | Two different types derive to the same schema `$id`. Rename one of them. Generic arguments are part of the id (`Page<Point>` is `Page_Point`; an array argument adds `_Array`, a tuple is `Tuple_A_B`), so two instantiations of one generic never collide. |
| `SCH006` | warning | An explicit `@Schema` argument cannot be fully evaluated at build time: a spread of a call (`...bodyOf(...)`), a `.map(...)`, a computed key or any other non-literal part. The message names each part. Publishing what was read would document a truncated contract, so the schema derived from the class is published instead, with the explicit `title` and `description` and `'x-explicit': 'partial'`; runtime validation still uses the real `@Schema` object. A partial entry is documentation and typing only: request validation and contract tests must not treat it as authoritative; the runtime `@Schema` object is what validates. Make the argument a literal (or a `const` of one) to publish it. |
| `ORM101` | warning; error in strict packages | A relation is read inside a loop over query rows that never populated it, so the read sees `undefined`/`[]`. See [N+1 diagnostics](n-plus-one.md). |
| `ORM102` | warning; error in strict packages | A query is awaited inside a loop. See [N+1 diagnostics](n-plus-one.md). |

Run `node packages/compiler/scripts/report-diagnostics.mjs <packageDir> [--fail-on CODE,...]` to list one package's diagnostics with a count per code and severity. `--fail-on` exits 1 when a listed code occurs as a `warning` or an `error`; `info` never fails it.

### Known findings in the framework packages

The triage of `users-http`, `teams-http` and `authz-http-admin` left these diagnostics open. `teams-http` has none.

| Code | Where | Cause | Fix |
| --- | --- | --- | --- |
| `SCH003` | `users-http` `UserMetadataDto` (`src/dto/metadata-dto.ts`) | The schema makes `Value` optional (`required: [Key, Type]`), the class declares it required. The schema types `Type` as `{ type: 'string', enum: [...] }`, the class as a literal union, which the drift rule reads as an enum. | Declare `public Value?: string`. For `Type`, drop `type: 'string'` from the schema (the `enum` alone says the same), or teach the drift rule that a string `enum` matches a literal union. |
| `SCH003` | `users-http` `arrow.common.banUserDTO` (`BanUserDto`, `Security.ts`) and `arrow.common.updateUserDto` (`UpdateUserDto`, `Users.ts`) | `reauthPassword` is in the schema (the fresh-authentication password) but not on the class. | Declare `public reauthPassword?: string` on both classes. |
| `SCH006` (was false `SCH003`) | `authz-http-admin` `AuthzAssignmentGrant`, `AuthzAssignmentPatch`, `AuthzLinkCreate`, `AuthzLinkPatch`, `AuthzRuleBody`, `AuthzPolicyBody` (`src/dto`) | Each schema is built at runtime (`{ ...bodyOf(...), description }`, `anyOf: KEYS.map(...)`). The analyzer cannot evaluate those parts, so the manifest publishes the schema derived from each class, marked `x-explicit: partial`, and `SCH003` skips them. | Export the bodies as literal schemas if the published contract must carry their exact constraints (`anyOf`, descriptions per field). |
| `SCH001` warning | `@spinajs/orm` `MetadataModel.Value` (`orm/src/metadata.ts`), reached through `users-http` `FilterableUserMetadata` | The `Value` accessor is typed `any`. | Type it `unknown` in `@spinajs/orm`. Out of scope for the triage: the type change reaches every metadata consumer. |
| `SCH001` info | `users-http` (5) and `authz-http-admin` (4) | Opaque by design: `unknown` values (`UserProfile.AdditionalData`, `CreateUserDto.Metadata`, link `attributes`) and models read from `@spinajs/users` declaration files (`User`, `UserMetadataBase`, `FilterableUserMetadata`). | None needed. |

`runDoctor` runs consistency rules over a manifest and is exported from the same package. Its rules are `DI001` to `DI003`, `HTTP001` to `HTTP007` (duplicate, unguarded, shadowed and ambiguous routes, `@Public` markers, and pages without a page parameter), `CFG001` to `CFG004`, `BLD001`, `ORM001`, `SCH003`, `SOCK001` to `SOCK006`, the authorization rules `AUTHZ001` to `AUTHZ009` (unguarded socket entries and queue handlers, unknown permissions, resource mismatches, unfiltered fields, system tasks without a reason, and the [flow findings](authz-flow.md) `AUTHZ001`, `AUTHZ002` and `AUTHZ006`), `WF001` to `WF003`, the SQL rules `SQL001` to `SQL006`, `SQL010` and `SQL011` (every `sql` template checked against the models), and the [tenancy rules](doctor.md#tenancy-rule-details) `TEN002` to `TEN011`, `TEN013` and `TEN014`; `spinajs doctor` adds `DOCTOR` when it cannot read the manifest. Each is listed with its severity in [doctor](doctor.md#rules).

## TypeScript version

The analyzer depends on `typescript` pinned to `~5.9.0` and uses the in-process compiler API. It does not use the application's compiler. An application can build with TypeScript 7 while the analyzer reads the same sources with 5.9; the package's tests type-check a fixture with TypeScript 7 and compare the 5.9 analysis with a stored snapshot to catch drift in what the two accept.

## Related pages

- [doctor](doctor.md)
- [N+1 diagnostics](n-plus-one.md)
- [Authz flow findings](authz-flow.md)
- [Declaration markers](markers.md)
