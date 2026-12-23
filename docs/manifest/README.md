# `@spinajs/manifest`

The application manifest is a JSON file that lists what a build found in an app: controllers, routes, schemas, models, commands and more. `spinajs build` writes it, and an app that boots from it reads lists instead of scanning directories. This package holds its types, its JSON Schema, the readers and the functions that compare two manifests.

It does not analyse code. `@spinajs/compiler` builds the manifest, and `@spinajs/cli` has the commands.

## Install

`@spinajs/manifest` comes with `@spinajs/configuration`. Install it yourself only for a tool that reads manifests:

```sh
npm install @spinajs/manifest
```

## Features

| Feature | What it does |
| --- | --- |
| [Runtime](#runtime) | How an app boots from a manifest: modes, the switch, package roots, bundles |
| [Manifest format](01-manifest-format.md) | Every section and type, and the rules for version, schema and hash |
| [Reading a manifest](02-reading-a-manifest.md) | Load and validate a manifest, find the files and packages it names |
| [Tools over a manifest](03-tools-over-a-manifest.md) | Merge, hash, route paths, contract checks, open entry points, the diff API |
| [Manifest diff and CI](diff-and-ci.md) | Compare two builds and fail a pull request on a breaking change |
| [Deploying a manifest-built app](deploying.md) | Image build, environment variables, probes, shutdown, troubleshooting |
| [Production checklist](production-checklist.md) | Ten checks before the first deploy |
| [Recipes](recipes/README.md) | Step-by-step guides, from a first build to a one-file bundle |

## Quick start

```sh
npx spinajs build                                  # writes app.manifest.json
SPINAJS_MANIFEST_MODE=prefer node lib/index.js     # boots from it
```

[Build a manifest and boot from it](recipes/01-build-and-boot-from-a-manifest.md) explains each step.

## Runtime

`@spinajs/manifest` exports the runtime that a boot reads from instead of scanning directories. These are its main functions; [Reading a manifest](02-reading-a-manifest.md) describes them all.

| Export | Purpose |
| --- | --- |
| `MANIFEST_TOKEN` | `'__manifest__'`, the DI key the loaded manifest is registered under. |
| `loadRuntimeManifest({ path, mode, validate?, warn? }, cwd?)` | Reads the manifest and checks its version and hash. `off` never reads; `prefer` returns `undefined` when the file is missing, and warns and returns `undefined` when its hash does not match; `require` throws in both cases. A file with another `manifestVersion` throws in both modes. Relative paths resolve against `cwd`. A file whose hash matches is not checked against the JSON Schema again: `spinajs build` checks the file it wrote and removes one that fails, and the hash proves it is unchanged. `buildAppManifest` called directly does not check it; `app.root`, which the hash leaves out, is checked whenever it is not a string. An edited or stale file is checked first, so a broken one still throws `ManifestValidationError`. `validate: true`, or `SPINAJS_MANIFEST_VALIDATE=1` or `true`, checks every file. |
| `manifestFileFor(entry, manifest, cwd)` | Built `.js` file of an entry: `src/x/y.ts` of package P becomes `<root of P>/<outDir>/x/y.js`. |
| `packageRootOf(name, manifest, cwd)` | Install root (real path) of a package listed in `manifest.packages`: `node_modules/<name>` of the nearest ancestor of the app root that has it, as node resolves it, also for an ESM-only package whose `exports` hide `package.json`; Node resolution is the fallback. |
| `appRootOf(manifest, cwd)` | App root: `SPINAJS_MANIFEST_ROOT` if set (even when `app.root` exists), else `app.root` when it exists on this machine, else `cwd`. |

`outDir` (relative to the package root, default `lib`) is recorded per package in `package.outDir` and `packages[].outDir`, and for the app in `app.outDir`. It comes from the `outDir` of the package's tsconfig.

`package.configFiles` and `packages[].configFiles` list the package's built config files relative to its `outDir` (`config/log.js`, `config/log.production.js`), collected by the compiler from `src/config/**`. With a manifest, `@spinajs/configuration` loads these instead of globbing `node_modules/@spinajs/*/lib/config`: the same files, at the same place in the merge and in the same order, so the merged configuration is the one the walk gives. A manifest whose fragment predates the field globs that package's one config dir. Like the walk, only `@spinajs/*` packages contribute config files.

A manifest built on one machine and run on another (container image, bundle) keeps working when `app.root` no longer exists there: the working directory is used, or set `SPINAJS_MANIFEST_ROOT` to the deployed app directory. Every manifest-backed source resolves files through `manifestFileFor`, so the remap applies to config files, controllers, migrations and reflection alike, with the root containment and hash checks unchanged.

The `system.manifest` configuration section (`path`, default `app.manifest.json`; `mode`, default `off`) selects the file and the mode; it is defined by `SYSTEM_CONFIGURATION_SCHEMA` in `@spinajs/configuration`.

### Bundle

`packages/http-socket-example` shows an esbuild bundle that boots in `require` mode from a directory with no `node_modules` at all (`npm run bundle`, output in `dist/bundle`):

- `app.mjs` holds the app and every dependency. It sets `SPINAJS_MANIFEST_ROOT` and `SPINAJS_MANIFEST` to its own directory, so the manifest built from the source tree still verifies. `main.mjs` is the launcher: it turns on Node's compile cache and imports `app.mjs` (see [Compile cache](../http/README.md#compile-cache)).
- `package-roots.json` maps each listed package to a directory under the bundle (`packages/<name>`); `app.mjs` points `SPINAJS_PACKAGE_ROOTS` at it. See "Package roots" below.
- Package config files are separate small bundles at `packages/<pkg>/<outDir>/config/`, because the configuration source imports them by path. They are standalone module copies, not part of `app.mjs`: safe while they are plain data, but a config file that imports stateful modules would get its own instance of them.
- `app.mjs` defaults `SPINAJS_MANIFEST_MODE` to `require`; the DI loader refuses a file under the bundle root that it did not bundle.
- Controller, socket controller, schedule and migration files the manifest lists are inlined into `app.mjs` and handed to the runtime's import by path through the DI module loader (`__module_loader__`), so they are the same module instances as the app's own imports.
- `typescript` is replaced by a stub that throws on use: manifest mode does not call it.
- `glob` is not inlined: `off` mode, a package fragment without `configFiles`, glob syntax in a config dir path or a custom file pattern needs `glob` installed next to the bundle, and fails with an error naming that cause otherwise.

### Package roots

`SPINAJS_PACKAGE_ROOTS` is an opt-in for apps that ship without `node_modules`: it names a JSON file mapping a package name to a directory relative to the app root (`{ "@spinajs/http": "packages/@spinajs/http" }`). `packageRootOf` consults it first, so config files, controllers, migrations and reflection all find the package through the same resolve. A mapped directory that leaves the app root (lexically or through a symlink) is refused; every file still goes through `manifestFileFor`, with its containment checks, and the manifest hash is verified as before. A package that is not in the map, or whose directory does not exist, is located the usual way: a listed package that is not installed is skipped, and a missing direct dependency fails `require` mode. Without the variable nothing changes.

### One switch

`ManifestConfigurationSource` (`@spinajs/configuration`, Order 0) decides the effective `system.manifest` once per configuration load, before any package config file loads:

1. `SPINAJS_MANIFEST_MODE` and `SPINAJS_MANIFEST` (environment) win;
2. then `system.manifest` from the app's own config dirs (`src/config`, `lib/config`, `dist/config`, `build/config`, `config`, the app and custom dirs; common file, then the `APP_ENV` file). These are read before anything else, without the `node_modules` walk; a JS file is imported without running its `onConfigLoad`;
3. then the defaults.

It registers the result under `MANIFEST_SETTINGS` and the loaded manifest under `MANIFEST` (`MANIFEST_TOKEN`), and the final configuration's `system.manifest` is set to the result, whatever a later source or `onLoad` merged there. The file sources, `ListFromFiles` / `ResolveFromFiles` (`@spinajs/reflection`) and the http and orm sources read `manifestSettingsOf(container)` / `activeManifestOf(container)`; socket contract enforcement (`@spinajs/http-socket`) and `SwaggerService` (`@spinajs/http-swagger`) read `effectiveManifestOf(container)`, which falls back to the `system.manifest` key and the file it names only in an app whose container holds no decision (built without the configuration source); contract testing (`@spinajs/testing`) defaults to the manifest the app container registered; `bootedManifestOf(container)` returns `{ mode, hash }` of the manifest the app booted from, with `hash: null` when it booted without one, and never throws; the hash was checked only when `ManifestConfigurationSource` loaded the file, not for a manifest a host or `withManifest` registered (`/telemetry/health` reports it, see [Check what runs](deploying.md#check-what-runs)); a `system.manifest` key that reaches the configuration any other way switches nothing. An unknown key in the app's `system.manifest` is logged as a warning (the schema then drops it). Only the environment and the app's config files set the switch; a `system.manifest` from another source (a static or remote source, `onLoad`) is replaced by the effective value.

At runtime `system.dirs.*` does not narrow what the manifest sources return: `spinajs build` decided what the manifest lists (see [The app's own classes](#the-apps-own-classes)). They sort it like a directory scan does (`glob`'s locale-aware order, migrations with the unsuffixed files first), so load order is the same in both modes, although the compiler sorts by code unit to keep hashes stable.

`ListFromFiles` and `ResolveFromFiles` map `configPath` to a manifest section (`MANIFEST_SECTIONS`: `system.dirs.controllers`, `socketControllers`, `schedules`, `cli`, `migrations`), or take it from `options.manifest`. The default mapping applies only without a `typeMatcher`. They read the scanned dirs from the root container's Configuration, and the manifest and its mode from the decorated instance's container lineage.

In tests, `withManifest(manifest, mode = 'prefer')` from `@spinajs/testing` registers both for `createTestApp({ register })`. A decision registered in the container's own registry before the configuration loads (this helper, or a host) wins over all three steps above and is kept with its manifest, also for apps built from a `FrameworkConfiguration` subclass.

### What changes when you switch manifest mode on

Check these before you set `prefer` or `require` (`off` changes none of them):

- **Sources come from the manifest.** Controllers, socket controllers, schedules, CLI commands, migrations and `@spinajs/*` config files are taken from the manifest instead of scanning directories. A class the last `spinajs build` did not record is not loaded: rebuild the manifest after code changes. In `require`, a missing manifest fails the boot.
- **Route parameter names come from the manifest.** `ManifestControllerMetadata` answers for every controller the manifest lists, so `typescript` is not loaded to parse controller declarations. In `require`, a controller with a source file that the manifest does not list fails registration with `NoControllerMetadata`; in `prefer` it falls back to the TypeScript cache. See [Controller cache and CLI](../http/21-controller-cache-and-cli.md#metadata-providers).
- **Request arguments are validated against derived schemas.** An argument without an explicit schema (`route.Schema`, the decorator's, the class `@Schema`) is checked against the schema derived from its TypeScript type: wrong types, literal unions and enums, and `NaN` numbers answer 400, and nested objects and single body fields reject undeclared properties. Constraints written only in a removed `@Schema` (`format`, `minLength`, `pattern`) are not derived; keep the `@Schema` or add JSDoc tags ([DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md)). See [Validation from the manifest](../http/04-route-arguments.md#validation-from-the-manifest).
- **Derived validation has no `$data`.** A class with its own `@Schema` keeps it, so this only reaches a `$data` rule behind a wrapper, such as an argument typed `{ span: Span }` where `Span` uses one: `require` fails the boot and `prefer` leaves that argument unchecked, with a warning. Socket contracts do support `$data`.
- **Query, path and header values are coerced.** Handlers of `@QueryField()`, `@ParamField()`, `@HeadersField()` and object-typed `@Query()` get the derived types instead of strings: `query.exact === 'true'` turns `false`, because `exact` is now the boolean `true`, `?ids=7` becomes `[7]`, and a repeated scalar (`?page=1&page=2`) answers 400.
- **Decorator metadata becomes optional.** Argument types (`@Body() dto: Dto`, `@Param() id: number`), socket `@Payload` and `@FromDI()` types and the types of `@Autoinject()` / `@LazyInject()` properties that name none come from the manifest (`TypeRef.ref`, `diArgs`, `classProperties`) when the build emits no `design:*` metadata. See [Building without decorator metadata](#building-without-decorator-metadata).
- **Undeclared root keys of a whole body are dropped from the argument.** A DTO built from a whole body (`@Body()` as the only body argument, `@BodyField()`) gets only its declared root keys; read others (`reauthPassword`, a CSRF token) from `req.body`, which stays as sent.
- **The served OpenAPI document has no middleware answers and no `@produces` types.** `@spinajs/http-swagger` serves `manifestToOpenApi()`, which sees no runtime middleware: no `429` of `@RateLimit`, no `X-RateLimit-*` headers, no `x-rate-limit`. Document them with `@response` where a generated client needs them. It does not read `@produces` either: a route's success answer is `application/octet-stream` for a file route, `application/json` when its return type has a schema, and has no content otherwise. See [middleware answers](../http-swagger/07-openapi-builder.md#important-behaviour).

### Runtime modes

| `system.manifest.mode` | Behaviour |
| --- | --- |
| `off` (default) | Directory scans and the `node_modules/@spinajs/*` config walk, as before. The manifest is never read. |
| `prefer` | Uses the manifest when the file exists and its hash matches, else discovery. With a manifest in use, a class it does not list is not loaded. |
| `require` | The manifest is the only source of controllers, migrations, schedules, socket controllers and CLI commands. A missing manifest fails the boot with `ManifestMissing`, a stale or edited one with a hash error. |

Environment overrides: `SPINAJS_MANIFEST_MODE` and `SPINAJS_MANIFEST` (the file) beat the app's config; `SPINAJS_MANIFEST_ROOT` names the deployed app directory when `app.root` does not exist on the machine that runs it.

With a manifest in `require` mode the boot skips: the `node_modules/@spinajs/*` config walk (package config files come from `packages[].configFiles`; set `WORKSPACE_ROOT_PATH` to skip the hoisting-root detection too), the controller, migration, schedule, socket controller and CLI command directory scans, the `.d.ts` parsing of the controller cache, the `typescript` load, and `glob` and `minimatch`: the app's own `config/` dirs are listed with one `readdir` per directory, in the order `glob` gives, and `glob` loads only for a translation or schema dir that exists, a package fragment without `configFiles`, or a config dir whose path has glob syntax in it. Each package root is located once per loaded manifest. A manifest entry's file costs one `lstat` per path part below its package root, on every call: only when a part is a link or missing are the real paths of the root and the file taken, so a directory swapped for a link after an earlier lookup is still refused.

`packages/compiler/test/e2e/boot-from-manifest.test.ts` proves this on the `app-basic` fixture: it installs the compiled fixture next to only the `@spinajs` packages it depends on, boots it in `require` mode in a fresh process, and compares what it serves with an `off` boot that scans. Both boots serve the same controllers, schedules, commands, socket commands and migrations; only the order of the migrations differs (discovery lists the app's dir first, the manifest by package).

The manifest holds what discovery finds. A dependency's fragment (built with `declaredDirsOnly`, as `scripts/build-fragments.mjs` does) lists a controller, socket controller, schedule, command, migration or workflow only when its file is under a `system.dirs.*` dir that the package's own config declares for that section; classes outside them are registered by importing the package (migrations, `AccessPushSocket`) or by an opt-in subpath (`@spinajs/upload/scheduler`), or are not served at all. Abstract classes are never listed.

### The app's own classes

`spinajs build` checks the app's controllers, socket controllers, schedules, CLI commands, migrations and workflows against the `system.dirs.*` the app runs with. A class discovery never loads is not loaded from the manifest in `prefer` or `require` either. These six are the sections discovery scans; models and queue messages have no `system.dirs` scan and stay as they are. Workflows are found by a scan of `system.dirs.workflows` in every manifest mode, so the manifest loads none and lists no `scanFiles` for them; their `mountedBy` marks what that scan does not load.

1. The CLI boots `Configuration` and reads `system.dirs`. That value holds the app's config for this `APP_ENV` and the dirs `--app`, `--apppath` and `--config-path` add. An empty `system.dirs.migrations` falls back to the dirs the orm scans in that case (`defaultMigrationDirs()`).
2. It hands them to the compiler as data (`buildAppManifest({ effectiveDirs, defaultDirs, requireAppDirs })`); the compiler never evaluates config. Each dir maps back to the sources through the `tsconfig` `outDir` and `rootDir`, so `lib/controllers` becomes `src/controllers`. A dir above the `outDir` or the `rootDir` covers all sources. A dir outside the app, such as a package's, or one with no source folder behind it, maps nothing.
3. A scan imports every file under a section's dirs, at any depth. Each section then has its own rule for what that brings in, and the build applies it:

| Section | What discovery serves |
| --- | --- |
| Controllers, CLI commands | A class a file under the dirs **exports at runtime**, wherever it is declared. A barrel, `export *` and `export const Served = X` count, with the module rules for a name collision: a local export wins over a star, and two stars with different classes export neither. A non-exported class does not count, and neither do the forms that emit nothing: `export type { X }`, `export type *`, `export { type X }`, and `export { X }` of an `import type` |
| Schedules, socket controllers, migrations, workflows | A class in **any file that import loads**: under the dirs, or reached from there by an import that survives compilation. These register themselves as their module is evaluated, so an export is not needed. An import used only as a type is elided, and brings nothing in |

File names count too, as in a scan. Every section but migrations matches `.ts` and `.js` files that are not `.d`, so a `.json` or `.mts` file under a dir is not scanned. A migrations dir also matches `.mts`, `.cts`, `.mjs` and `.cjs` files. Its file must have a name with no dot, or one ending in `.<env>` compared literally with the normalized `APP_ENV`, whatever the rest looks like: `legacy.old.ts`, `helper.util.ts` and `Foo_2026_07_29_10_00_00.test.ts` belong to environments called `old`, `util` and `test`. The environment is known only at boot, so the manifest applies that test there, to entries and scan files alike, and such a file stays out of every other environment. A migration that only a tagged file imports gets `mountedBy`, because it must not load in the others.

| The class | In the manifest | Loaded from the manifest | Reported |
| --- | --- | --- | --- |
| Discovery serves it, by the rule of its section | Yes | Yes | No |
| Anything else | Yes, with `mountedBy: 'di'` | No | `CMP006` warning: class, file, dirs searched |

An entry with `mountedBy` keeps the class's metadata, but nothing imports the class for it. It runs only if something registers it, exactly as in discovery: an import that runs its decorators, `DI.register(X).as(BaseController)` that is really reached, `@Injectable(BaseController)` in a file something imports, your own `ControllerSource`, `Controllers.add()`. The compiler cannot tell whether that happens, so a registered class still gets `CMP006`. When it does run, the runtime finds its entry for parameter names, types without decorator metadata, request validation and socket contracts, and `require` accepts it. Entries that share a class name, such as an abandoned copy of a live controller, are told apart by the class's own file, so a flagged copy does not disturb the live class.

A scan also imports files with no class of their own, and those run: `src/controllers/register.ts` with `DI.register(X).as(BaseController)`, or `src/schedules/index.ts` with `import '../elsewhere/Task.js'`. The manifest lists them in `scanFiles`, per section, and importing a section imports them too, unless the file was not built. Only the app's own `scanFiles` count.

A class in a module that does not export it, in the four sections that register on import, is recorded with `exported: false`. Any other listed class missing from its module means a stale manifest and fails with `ManifestMissing`, in all five sections the manifest loads: rebuild.

The build does not follow `await import()`, because such a call may never run. A class only that loads gets `CMP006`, and it still runs when the call does: the entry keeps its metadata, so only the warning is wrong.

| What reads the manifest | Entries with `mountedBy` |
| --- | --- |
| `ManifestControllerSource`, `listFromManifest` (socket controllers, schedules, commands, migrations) | Skipped: this is what keeps the class unloaded |
| `ManifestControllerMetadata`, the runtime type fill, request validation, socket contracts | Read: a route a registration serves is typed and validated as any other |
| `spinajs doctor` | Read: a route a registration serves must stay guarded, so its rules report these too |
| `generate:openapi`, `generate:client`, `generate:asyncapi` | Left out: nothing static can tell that the registration runs. The Swagger UI of `@spinajs/http-swagger` lists what is really mounted, so it shows a class that is served |
| `manifest:diff` | Left out of routes, migrations and the other contract sections, so a change to such a route is not reported there, and moving a registered class out of the dirs shows as a breaking removal. A change to its permissions is reported, not breaking, and marked as conditional |

**When no dir applies.** What the build does depends on whether the config it read names any folder of the app:

| Case | Result |
| --- | --- |
| Some section's configured dirs map into the app | The config was read. A section with no dir is empty: its classes get `mountedBy`, each with `CMP006` |
| No configured dir of any section maps into the app, and the app has at least one class in the six sections | The build stops with `CMP007`, exit code 1, and writes nothing, naming what it searched. The orm's default migration dirs do not count: they exist without any config. Usual causes: `lib/config` is not compiled, the build runs from another folder, or it lacks the `--app`, `--apppath` or `--config-path` the app runs with |
| The same, with `--allow-no-dirs` | For an app that really declares no dirs. The build goes on and every class except those under the default migration dirs gets `mountedBy`: nothing loads from the manifest, as nothing loads in discovery |
| No class in the six sections | Nothing to filter, so the build goes on: a config-only app of framework packages needs no dirs |

**The manifest reflects the config of the build's `APP_ENV`.** A config file of another environment (`*.prod.js`) that adds a dir counts only in a build under that environment. Run `spinajs build` with the `APP_ENV` (or `--env`) and the `--app`, `--apppath` and `--config-path` of the deployment, after compiling: the CLI reads `lib/config`, not `src/config`.

The build records the `APP_ENV` it ran under as `buildEnv` (omitted by a build without configuration). At boot in `prefer` and `require`, a running `APP_ENV` that differs from it logs one warning naming both, with the advice to rebuild; `off` and a manifest without `buildEnv` stay silent. It is only a warning: the dirs may be the same in every environment, and a staging image promoted to production is legitimate. `buildEnv` is part of the manifest hash and `MANIFEST_VERSION` stays 2.

The build records the `@spinajs/compiler` version that produced it as `compilerVersion`, which the hash leaves out like `generatedAt`, so upgrading the compiler alone does not change the hash. `manifest:diff` warns when base and head record different versions (see [Diffing two manifests](#diffing-two-manifests)).

The build records the `http.routes.middlewares` of its configuration as `globalRouteMiddlewares`, one `{ type }` per entry in config order, a class entry by its name with `fromClass: true`, an entry that passes options with `withOptions: true` (omitted when there are none). The values of the options are never recorded: config values can hold secrets or objects that do not serialize. The runtime still reads the configuration it boots with; the field documents what every route gets before its controller's and its own middlewares (a global whose type the controller or route also declares is left out there), and lets `spinajs doctor` check the names without `--config` (`CFG004`, which skips class entries). It is part of the manifest hash.

The build records `isolation`, `column` and `rls` of `tenancy.orm` in its configuration as `tenancyDefaults` (omitted when the configuration sets none of them; a value of another type is left out). The values are recorded as the build's configuration holds them, before the coercion of the runtime's configuration schema, so a string `"true"` for `rls` is left out. They are what a tenant model gets where its `@Tenant(options)` says nothing, and `spinajs doctor` uses them without `--config` (TEN002, TEN003, TEN006, TEN007, TEN013, TEN014); with `--config` it reads the configuration instead. The runtime ignores the field. It is part of the manifest hash.

A controller's or route's `middlewares` are listed in source order; the runtime applies decorators bottom-up, so it mounts one list in reverse. `options` are the literal arguments of `@Middleware(Type, ...options)`, the constructor options. A decorator that mounts its own middleware (`@Accepts`, `@BotCheck`, `@Idempotent`, ...) records `decoratorArgs`, its own literal arguments, which need not be the constructor options (`@Consumes('a', 'b')` passes `[['a', 'b']]`, `@Idempotent` fills in defaults). Either field is omitted when an argument is not a plain JSON literal in the source.

A route behind `@Idempotent` of `@spinajs/http` also carries `idempotency: { required }`, read from its
`IdempotencyMiddleware` entry. `required` is the decorator's literal `required` option. It is `false` when the option is
absent or the argument is not a literal; the compiler then reports the argument as `CMP001`. An inherited route keeps
its base's value unless the subclass redeclares the method with its own `@Idempotent`. Every other route has no such
key, so `@Idempotent` changes nothing in the manifest of an app that does not use it, hash included. Generators read this field; they do not search `middlewares`.

A build with `--no-schemas` records `schemaDerivation: false`. Its socket contracts then have no payload schemas, so a boot in `require` fails naming them and `prefer` logs one warning; see [the contract table](../http-socket/02-controllers.md). `off` and a manifest without the field stay silent.

**Run it from the folder the app runs from.** `system.dirs` is usually computed from `process.cwd()`, so the build warns with `CLI001` when that is not the `tsconfig` folder. It is a warning and not a refusal, because an app that runs from its build folder gets the right dirs only from there. A configured dir of the app with no source folder behind it gets `CMP008`, so a partly wrong working directory shows as more than per-class warnings. Paths are compared physically, so a release folder behind a symlink maps either way, and `manifest.app.root` holds the physical path. A manifest carried from one release folder to the next keeps pointing at the old one while that folder exists: set `SPINAJS_MANIFEST_ROOT` in such a layout.

**The CLI sees only what it can read.** `--app`, `--apppath` and `--config-path` stand in for the `app`, `appBaseDir` and `cfgCustomPaths` options. A value an app sets only in code (those options passed to `FrameworkConfiguration`, `configuration.set()`, a `Configuration` subclass) does not reach the build: pass the matching option, or put the value in a config file.

A direct call of `buildAppManifest` without `effectiveDirs` marks nothing.

### Authorization facts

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

### Tenancy facts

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

### Cache facts

`cacheModels` lists every model whose writes `@spinajs/cache-orm` tracks: each `@Cacheable(options)` class, also through a base class, and each `registerCacheable(Model, options)` call, by `ModelEntry.id`, with what the options state as literals (`ttl`, `partitionBy`, `cache`). A fragment has the section only when its package declares such a model; an application without `@spinajs/cache-orm` has none. `spinajs doctor` reads it for `CACHE003`, and `manifest:diff` compares it (see [Cache](diff-and-ci.md#cache)).

### Personal data

`personalData` lists the personal-data declarations of `@spinajs/privacy`, one `PersonalDataEntry` per declaration, by `ModelEntry.id` (also of a model another package declares):

| Declaration | Entry |
|---|---|
| `@DataSubject(options)`, `registerDataSubject(Model, options)` | `subject: true`, `subjectType` |
| `@PersonalData.Model(options)` | no `column`; `erase`, `retention`, `retentionFrom`, `purpose` |
| `@PersonalData(options)` on a column, `registerPersonalData(Model, column, options)` | `column`, `category`, `erasedValue`, `retention`, `retentionFrom`, `purpose` |

`erasedValue` is `unique` for `erasedValue: 'unique'` (erasure writes a value per row, for a column under a unique index) and `constant` for any other literal; the value itself is not recorded. `manifest:diff` compares the section and flags a removed or loosened declaration as a widening (see [Personal data](diff-and-ci.md#personal-data)).

### Data map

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

### Route pagination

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

### Diffing two manifests

`manifest:diff` (`diffManifest`) matches routes by `METHOD fullPath`. A route a controller inherits is an ordinary route of that controller, so a change in its base, such as a new required field in the body type the subclass binds, shows on the subclass's path, and a class `@Access` a subclass adds shows on each inherited route. A controller a subclass replaces with an unconditional `DI.register(Sub).as(Base)` is left out, as the runtime mounts only the subclass. The subclass is kept even when it lives outside `system.dirs`, because the runtime serves it in the slot of the base the manifest loads. This is a static guess that assumes the module holding the registration runs; if nothing imports that module, the base serves instead.

A registration inside a `Bootstrapper`'s `bootstrap()`, any other function, a loop, a `try` or behind an `if` counts as conditional, since only a boot decides it: both controllers are kept, so on a path both serve `generate:openapi` fails with `duplicate operation` and `spinajs doctor` reports HTTP001. Register an override at module top level.

The first diff after upgrading to a compiler that records inherited routes shows them as added, and the routes of a subclass without its own `@BasePath`, recorded before under its class name, as removed and added under the inherited path. When base and head record different `compilerVersion` values, or only one records it, the report carries a warning: under the result line in Markdown, in `warnings` in JSON. Rebuild the base manifest with the new compiler to compare like with like.

### Building without decorator metadata

An app that boots in `prefer` or `require` can compile with `"emitDecoratorMetadata": false` (`experimentalDecorators` stays on). Set it in the tsconfig `spinajs build` reads: `classProperties` is recorded only then. The compiler records what the metadata would have held (see [Runtime types](../compiler/README.md#runtime-types)). At boot:

- `@spinajs/configuration` imports every class `classProperties` names, at the end of `Configuration.resolve()`, so the first resolve of a sync service stays sync. A class that cannot load fails the boot in `require` and is logged in `prefer`. These imports are the one thing a build without metadata does earlier than a build with it: a class file that resolves `Configuration` with a top-level `await` would wait for itself.
- `@spinajs/http` types each argument whose `RuntimeType` is missing before the routes are built, so validation, the scalar schemas and DTO hydration behave as with metadata. `@spinajs/http-socket` does the same for `@Payload` and `@FromDI()` before the handlers register. Both fill a copy: the class descriptor stays as decorated, several boots in one process do not share what they filled, and the routes a boot serves are `BaseController.Routes`.
- A route a controller inherits is on the controller's own entry: the compiler records it there with the subclass's path and types. For a manifest built before that, the runtime looks it up along the class chain, in `controllers` and then `controllerBases`. Request validation finds it the same way, with metadata too. Socket handlers are recorded the same way, on the socket controller's own entry; for an older manifest the runtime merges them from `socketControllerBases`, for types, derived payload schemas and contract checks.
- `@spinajs/di` collects every property decorated without metadata. After `Configuration`, after the controllers load, in `Orm.resolve()` and before socket handlers register, a `require` boot fails listing every one the table lacks, and `prefer` logs a named error for each. That is the signal for a build compiled without metadata from a tsconfig that says otherwise. A class that loads later still fails when its owner is resolved. The list is process-wide, as decorators are, and the table belongs to one manifest: a test process with classes its manifest does not list, or two apps with different manifests in one process, call `forgetPendingProperties(owner?)` from `@spinajs/di` before the boot (see [createTestApp](../testing/01-create-test-app.md#building-without-decorator-metadata)).
- `@spinajs/di` records an `@Autoinject()` or `@LazyInject()` property as pending. When the owner is resolved, the container asks the property type resolver that `@spinajs/configuration` registers with the manifest decision, for the type and for whether the property is a list: `@Autoinject(X)` on an array or `Map` property injects the list, as with metadata.
- `resolveTypeRef(ref, manifest)` imports every referenced file through `manifestFileFor` (root containment), memoised per manifest.

What happens when the manifest has no answer:

| Case | `require` | `prefer` | `off`, or no manifest |
| --- | --- | --- | --- |
| A route argument, `@Payload` or `@FromDI()` it cannot type, or whose entry describes another argument | fails the boot, with the reason when the compiler recorded one | logs a named error, stays untyped | logs a named error, stays untyped (a `@Payload` is read as a plain object) |
| An `@Autoinject()` / `@LazyInject()` property the table does not list | fails the boot, listing them | logs a named error at boot; `ResolveException` when the owner is resolved | `ResolveException` when the owner is resolved |
| An `@Autoinject(X)` / `@LazyInject(X)` property the table does not list | fails the boot, listing them | logs a named error at boot, injects one instance, even for a list | injects one instance, even for a list |
| A property with a row but no type: a decorator of your own that names no class, a class the manifest cannot name | fails the boot, listing them | logs a named error at boot; `ResolveException` when the owner is resolved | `ResolveException` when the owner is resolved |
| An `@Autoinject(X)` / `@LazyInject(X)` list resolved before `Configuration` | fails the boot, listing them | logs a named error at boot, keeps the one instance | injects one instance |
| Two classes of one name, in any packages, that declare the property differently | `ResolveException` | `ResolveException` | |

The runtime knows a class by name alone. Two classes of one name that declare a property alike are fine; rename one otherwise, or pass the type to the decorator.

**Order: `Configuration` comes first.** The manifest is read inside `Configuration.resolve()`, and the property types are ready when it returns. A class with a property that names no type cannot be resolved before that, in any mode: not a `Bootstrapper`, which the entry point resolves first, nor a class your `main` resolves before `Configuration`, nor a `ConfigurationSource`. Such a class throws `ResolveException` saying so. Pass the type to the decorator (`@Autoinject(Dep)`), or resolve `Configuration` first.

A type passed to the decorator works at any time for a single class only. Whether a property is a list comes from the manifest too, so `@Autoinject(Plugin) list: Plugin[]` resolved before `Configuration` gets one instance. The check after `Configuration` then fails a `require` boot, or logs a named error in `prefer`, naming the property. Resolve `Configuration` first, or state the list with `@Autoinject(Array.ofType(Plugin))`.

An argument of a kind that never reads its type (`@Req`, `@Res`, `@Ip`, `@RequestId`, `@UserAgent`, `@Referer`, `@RawBody`, `@AcceptType`, `@RequestStream`, `@ContentDigest`), or whose type `@Type(X)` sets, never fails a boot: an annotation the manifest cannot name records `Object`. Any other argument typed by a class of a package without a manifest fragment, such as luxon's `DateTime` on `@Query()`, fails `require`: name the class with `@Type(DateTime)`.

Models work too. `@HasMany`, `@HasManyToMany`, `@Virtual` and `@JunctionTable` read the class the property declares from `classProperties` when a relation is first built, because a model file loads before the boot. `@AutoinjectService` is typed like `@Autoinject()`. Two things stay different without metadata:

- `@CreatedAt`, `@UpdatedAt`, `@SoftDelete`, `@Archived`, `@DateTime`, `@Bool` and `@Set` use the type only to refuse a wrong one when the class is defined. Without metadata that check does not run: `@Bool() x: string` loads, and gets the boolean converter.
- A property under a decorator of your own has a row with its list shape and no type, because the compiler knows the decorators by name. A wrapper around `Autoinject(Dep)` works, a list too. A wrapper that names no class fails a `require` boot saying so, and in `prefer` logs a named error and throws `ResolveException` when its owner is resolved or a relation is first built. A relation's wrapper has no type to pass: put `@HasMany` back on the property.

Relations read the root container, as the ORM does elsewhere, so an app in an isolated child container with its own manifest needs `withManifest` to hold it in root.

`packages/compiler/test/e2e/boot-from-manifest.test.ts` boots `app-basic` compiled with `emitDecoratorMetadata: false` in `require`, in a separate process, and compares what it serves with the build that has metadata. `orm-no-metadata.test.ts` does the same for a timestamped model with relations against sqlite.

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
