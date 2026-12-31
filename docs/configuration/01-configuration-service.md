# Configuration service

`FrameworkConfiguration` is the Node implementation of the abstract `Configuration` service. It builds the configuration tree once, when it is first resolved, and answers every read from that tree. Resolve it before anything reads config: `await DI.resolve(Configuration)`.

## How it works

`FrameworkConfiguration.resolve()` runs once per container, when the service is first resolved:

1. **Check sources.** `Container.hasRegistered(ConfigurationSource)` must be true, or it throws `InvalidOperation('No configuration sources configured...')`. `JsFileSource` and `JsonFileSource` register themselves on import, so a Node app always passes.
2. **Check options.** `cfgCustomPaths` must be an array, or it throws `InvalidArgument`.
3. **Build the validator.** `initValidator()` creates the Ajv instance (see [Schema validation](06-schema-validation.md)).
4. **Resolve the sources.** `loadSources()` resolves `Array.ofType(ConfigurationSource)` with the constructor arguments `[RunApp, CustomConfigPaths, AppBaseDir, Env]` and sorts them by `Order`, ascending.
5. **Load.** `load()` builds the tree:
   1. resets the tree to `{}`;
   2. sets `process.env` to `process.env`, merged with the `process.env` DI value of its container, plus `APP_ENV` (see [Environments](02-environments.md));
   3. merges this package's defaults: `app.*`, and the `configuration.*` flags derived from that `APP_ENV`;
   4. calls `Load(this)` on each source in order, `LoadLayers(this)` on a file source, and deep-merges the result (see [Arrays](#arrays)); every `__configuration__` DI value joins the package layer, at the root;
   5. merges what `onLoad()` returns (`null` in `FrameworkConfiguration`; subclasses override it);
   6. sets `system.manifest` to the values [decided at the start of the load](12-manifest-settings.md#how-it-works);
   7. with an app (`RunApp`), appends `<AppBaseDir>/<RunApp>/<name>` to every `system.dirs.<name>` list (`applyAppDirs()`);
   8. resolves protocol strings with `loadProtocolVars()`, and throws `InvalidConfiguration` when one cannot be loaded (see [Config var protocols](05-config-var-protocols.md));
   9. takes the root key `$branches` out of the tree (see [Configuration branches](11-configuration-branches.md));
   10. wraps each object that holds a `ConfigVar` in a proxy, so reading the key returns the var's value.
6. **Validate.** `validate()` checks every registered schema in the container lineage, applies defaults and coercion, and throws one `InvalidConfiguration` listing every violation.
7. **Configure.** `configure()` calls `configure()` on every top-level section that defines one, with `this` bound to the configuration.
8. **Attach branches.** Validates the [branch values](11-configuration-branches.md) and attaches the branch resolvers and providers.
9. **Check property types.** With a manifest, imports the property types it records and checks the decorated properties (see [Manifest settings](12-manifest-settings.md#property-type-checks)).
10. DI caches the instance. Every later `DI.resolve(Configuration)` in that container returns it.

A failure in steps 1 to 9 rejects the resolve, and DI does not cache the instance.

```mermaid
sequenceDiagram
  participant App
  participant DI
  participant FC as FrameworkConfiguration
  participant S as ConfigurationSource[]
  participant P as ConfigVarProtocol[]
  App->>DI: resolve(Configuration)
  DI->>FC: new FrameworkConfiguration(options)
  DI->>FC: resolve()
  FC->>DI: resolve(Array.ofType(ConfigurationSource), [RunApp, paths, AppBaseDir, Env])
  loop each source, by Order
    FC->>S: Load(this)
    S-->>FC: partial tree, deep-merged, __configuration__ values in the package layer
  end
  FC->>FC: merge onLoad()
  FC->>P: getVar(path, tree) for each proto:// string
  FC->>FC: validate() against __configurationSchema__
  FC->>FC: configure() on each section
  FC->>FC: attach branches, check property types
  FC-->>App: Configuration
```

## Reading and writing

| Method | Effect |
| --- | --- |
| `get<T>(path, defaultValue?)` | Returns the value at `path` (`'a.b.c'` or `['a', 'b', 'c']`), with lodash `_.get` semantics. `defaultValue` is returned only when the value is `undefined`, or a lazy [`ConfigVar`](05-config-var-protocols.md) that is not ready yet. Throws `InvalidConfiguration` when `path` is inside a module a late schema refused. Inside a [configuration branch](11-configuration-branches.md) `get` answers the branch's values laid over the shared tree. |
| `set(path, value)` | Replaces the value at `path`, creating missing objects. After boot, the modules a schema covers at, under or above `path` are validated first; a violation throws `InvalidConfiguration` and nothing changes (see [Runtime changes](06-schema-validation.md#runtime-changes)). A path with a `__proto__`, `constructor` or `prototype` segment throws `InvalidArgument`, in `merge()` too. |
| `merge(path, value)` | Deep-merges `value` into the object at `path`; arrays are concatenated, also an array stored at `path` itself (`merge('http.middlewares', [mw])` appends `mw`). A no-op when `path` holds nothing or a scalar. Validated like `set()`. |
| `load()` | Rebuilds the tree from the sources, as in step 5. Values set with `set()` are lost. After boot, the new tree is validated and gets its schema defaults; a violation, or a protocol string that cannot be loaded, throws `InvalidConfiguration` and keeps the previous tree. |
| `mergeSource(sourceClass)` | Resolves a source, loads it and merges the result into the tree at once; its arrays replace. Validated like `set()`: a refused source is not added. Later `load()` calls run it after all other sources, whatever its `Order`. Its protocol strings resolve on the next `load()`. |
| `originOf(path)` | The layer that set the value at `path`: `'default'`, `'file'`, `'runtime'` or the class name of a source; `undefined` when nothing did. See [Where a value comes from](#where-a-value-comes-from). |
| `RootConfig` | The whole tree. |
| `RunApp`, `AppBaseDir`, `Env` | The app name, the apps directory and the environment from the options or the command line. |
| `NamedEnv` | The environment name something named, or `undefined` when the configuration runs on its default. See [Environments](02-environments.md). |
| `validateModule(schema)` | Checks one schema against the loaded tree; used by [`registerConfigurationSchema`](06-schema-validation.md). |
| `violationsAdded(path, value, over?)` | The violations that merging `value` at `path` would add to the modules a schema covers there, on the tree as it is now with `over` merged in. Changes nothing, and also works on the partial tree while a source loads; a source uses it to drop a value before it can fail the boot. An absent module is checked as `{}`. |
| `FrameworkConfiguration.checkedIn(container)` | The configuration of `container` that passed validation but is not cached by DI yet. |
| `check(path, value)` | The value as the schemas at `path` accept it, without writing it. See [Configuration branches](11-configuration-branches.md#checking-values-without-writing-them). |
| `checkBranchValues(values)` | `check` for a map of values by dotted path, checked together. See [Configuration branches](11-configuration-branches.md#checking-values-without-writing-them). |
| `setBranch(branch, path, value)` | Sets the value a branch lays over the shared one at `path`, checked like `set()`. See [Configuration branches](11-configuration-branches.md). |
| `isBranched(path)` | Whether any branch sets something under the root of `path`. See [Configuration branches](11-configuration-branches.md#reads-that-copy-a-value-once). |
| `activeBranches()` | The branches the current unit of work reads, the weakest first. See [Configuration branches](11-configuration-branches.md#which-branch-a-read-uses). |

## Configuration

`FrameworkConfiguration` takes `ConfigurationOptions` as its only constructor argument. Pass it as the resolve options: `DI.resolve(Configuration, [options])`.

| Option | Command line | Type | Default | Meaning |
| --- | --- | --- | --- | --- |
| `app` | `--app <name>` | `string` | `''` | App name. Adds the app's config directories (see [Config files](03-config-files.md)). |
| `cfgCustomPaths` | `--config-path <dir>` (one directory, relative to the working directory) | `string[]` | `[]` | Extra config directories, searched after all others, so they win. |
| `appBaseDir` | `--apppath <dir>` | `string` | `<cwd>/../apps/` | Directory that holds the apps; `<appBaseDir>/<app>/config` is searched. |
| none | `--env <name>` | `string` | `APP_ENV` | Environment name (see [Environments](02-environments.md)). |

The options win over the command line. A command-line value is its own token or follows an equals sign: `--env prod` or `--env=prod`.

`load()` sets this package's defaults before the sources merge, so a source can override them:

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `configuration.isDevelopment` | `boolean` | from the resolved `APP_ENV` | See [Environments](02-environments.md). |
| `configuration.isProduction` | `boolean` | from the resolved `APP_ENV` | See [Environments](02-environments.md). |
| `configuration.isLocal` | `boolean` | from the resolved `APP_ENV` | See [Environments](02-environments.md). |
| `app.name` | `string` | `'spinajs'` | Application name. |
| `app.version` | `string` | `'1.0.0'` | Application version. |
| `process.env` | `object` | the process environment | Filled by `load()`, not by a file. |

The package also registers the schema of the `system` section, `SYSTEM_CONFIGURATION_SCHEMA`:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.<name>` | `string \| string[]` | | a directory or a list of non-empty paths | Directories scanned for controllers, CLI commands and so on. The package that scans a list documents its name. |
| `system.dirs.locales` | `string[]` | `[]` | non-empty paths | See [Translation sources](../intl/03-translation-sources.md). |
| `system.dirs.migrations` | `string[]` | `[]` | non-empty paths | See [Migrations](../orm/10-migrations.md#discovery-directories). |
| `system.dirs.schemas` | `string[]` | not set | non-empty paths | See [Schema sources](../validation/05-schema-sources.md). |
| `system.manifest.mode` | `string` | `'off'` | `off`, `prefer`, `require` | See [Manifest settings](12-manifest-settings.md#configuration). |
| `system.manifest.path` | `string` | `'app.manifest.json'` | a path, relative to the working directory | See [Manifest settings](12-manifest-settings.md#configuration). |
| `system.usage.enabled` | `boolean` | `true` | | See [Anonymous usage data](#anonymous-usage-data). |

Other keys under `system` are allowed, so a package can add its own.

## Configure hooks

A top-level section may carry a `configure` function. It runs after validation, with `this` bound to the `Configuration`. Use it to set up third-party libraries from config, or to derive values.

```js title="config/locale.js"
export default {
  locale: {
    default: 'pl',
    configure() {
      this.set('locale.fallback', this.get('locale.default'));
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Configuration | `Configuration`, singleton per container (`@Injectable(Configuration)`) | `FrameworkConfiguration` | `BrowserFrameworkConfiguration` ([browser entry](10-browser-configuration.md)), `ElectronRendererConfiguration` (`@spinajs/electron`) | Subclass and `DI.register(MyConfiguration).as(Configuration)` before the first resolve. See [Replacing the configuration service](09-replacing-the-configuration-service.md). |
| Configuration sources | `ConfigurationSource`, resolved as `Array.ofType` | `ManifestConfigurationSource`, `JsFileSource`, `JsonFileSource` | `ConfiguratioDbSource` (`@spinajs/configuration-db-source`), `StaticConfigurationSource(...)` | See [Custom configuration sources](04-custom-configuration-sources.md). |
| Protocols | `ConfigVarProtocol`, resolved as `Array.ofType` in the configuration's container | none | `fs-path://`, `aws-secrets://`, `aws-parameters://` | See [Config var protocols](05-config-var-protocols.md). |
| Schemas | `__configurationSchema__` values in the container lineage | none | none | See [Schema validation](06-schema-validation.md). |
| Code-only config | `__configuration__` values (`DI.register(obj).asValue('__configuration__')`) | none | none | See [Custom configuration sources](04-custom-configuration-sources.md#the-__configuration__-value). |
| Environment override | `process.env` value (`DI.register(env).asValue('process.env')`) | none | none | Merged over `process.env` in `load()`; see [Environments](02-environments.md). |

### Configuration: extend the default service

Override these protected members of `FrameworkConfiguration`; all run inside `resolve()` or `load()`:

| Member | When it runs | Override to |
| --- | --- | --- |
| `onLoad(): unknown` | `load()`, after the sources | Merge values from code (tests, workers). |
| `loadSources(): void` | `resolve()`, before `load()` | Choose the sources; set `this.Sources = []` to skip files. |
| `configure(): void` | `resolve()`, after validation | Run extra setup; call `super.configure()` to keep section hooks. |
| `initValidator(): void` | `resolve()`, first | Add Ajv keywords or formats to `this.Validator` after `super.initValidator()`. |

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';

class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      http: { port: Number(process.env.PORT ?? 8080) },
    };
  }

  protected initValidator(): void {
    super.initValidator();
    this.Validator.addFormat('semver', /^\d+\.\d+\.\d+$/);
  }
}

async function main() {
  DI.register(AppConfiguration).as(Configuration);

  const configuration = await DI.resolve(Configuration);
  console.log(configuration.get<number>('http.port'));
}

void main();
```

## Arrays

An array is a value, like a scalar: the app's array replaces the one a package config sets. Package config files are the exception: among themselves they concatenate their arrays, so two packages can both contribute to one list.

The config files merge in two layers, and packages sit strictly below the app:

1. **Packages.** Every package config file (`node_modules/@spinajs/*/lib/config`, or the manifest's `configFiles`), in every format, common files then environment files. Arrays concatenate, so a package JSON file adds to what a package JS file set.
   Every `__configuration__` DI value comes first in this layer, so an app value beats it, for scalars too. Without a file source these values merge first, below every source.
2. **App.** Every other search directory (see [Config files](03-config-files.md#search-directories)), `src/config` included, common files then environment files of one format, then the same for the next format: JS first, JSON second. Arrays replace, so an environment file of the app replaces an array its common file set, and no package file can override the app, in any format or pass.

| Merge | Arrays |
| --- | --- |
| Package config files among themselves | concatenate |
| `__configuration__` DI values, which are package defaults: they lead the package layer | concatenate |
| The app's own config files, over the packages and over each other | replace |
| The result of each other source over the tree, `onLoad()`, `mergeSource()` | replace |
| `merge(path, value)` | concatenate |

A source merges in `Order`, and the file sources, which hold the package defaults, have `Order` `1`. A source below that loads first, so the package default replaces its value array. `StaticConfigurationSource(cfg)` defaults to `Order` `0`: to override a package array, give it an `Order` above `1`, as in `StaticConfigurationSource(cfg, 10)`.

Some arrays collect entries from several packages and the app, so they concatenate in every merge. `COMPOSED_CONFIG_ARRAYS` (exported) lists them; `*` matches one key, dots inside the key included:

| Path | Entries |
| --- | --- |
| `system.dirs.*` | directories scanned for controllers, migrations, CLI commands, ... |
| `fs.providers` | file providers, by name |
| `queue.connections` | queue connections, by name |
| `http.Static` | static file routes |
| `logger.filters` | log filters |
| `authz.rbac.roles.*.grants`, `.extends`, `.revoke` | the grants of a role, the roles it extends, the grants it takes away |
| `authz.rbac.serviceRoles.*` | the roles of a service principal |
| `authz.abac.policies` | ABAC policies |
| `authz.admin.guard.keepHolders` | role holders the admin guard keeps |
| `authz.fields.neverRead` | fields no response may carry |
| `validation.strict.idPrefixes` | schema ids validated without type coercion; a list that replaced the shipped one would put `authn.` and `authz.` input back on coercion |

```js
// @spinajs/http-socket ships  http: { socket: { transports: ['websocket', 'polling'] } }
// config/http.js
export default {
  http: { socket: { transports: ['websocket'] } }, // ['websocket']
  system: { dirs: { controllers: ['./lib/controllers'] } }, // added to the controller dirs of every package
};
```

To add to a package's value array instead of replacing it, call `merge()`, for example in a [`configure()` hook](#configure-hooks): `this.merge('http.middlewares', [requestId])`. `load()` rebuilds the tree without running the hooks again.

`mergeConfig(target, source, 'concat' | 'replace')` is the merge itself (`ArrayMerge` is the type of its last argument) and `isComposedConfigArray(path)` tells whether a path is composed, both exported for custom sources and tools.

## Where a value comes from

`originOf(path)` names the last layer that set the value at `path`, for example so that a settings page can show what a config file sets:

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

export async function settingRow(path: string) {
  const configuration = await DI.resolve(Configuration);
  return { path, value: configuration.get<unknown>(path), fromFile: configuration.originOf(path) === 'file' };
}
```

`fromFile` alone is no lock. With [`@spinajs/configuration-db-source`](../configuration-db-source/01-database-source.md#show-where-a-setting-comes-from) a file value stays only at the paths of `configuration_db_source.fileWins`, and that page shows how to label a setting.

| Answer | Set by |
| --- | --- |
| `'default'` | a package config file, a `__configuration__` value, this package's defaults or a schema default |
| `'file'` | a config file of the application: every [search directory](03-config-files.md#search-directories) but the package ones |
| the class name of the source, such as `'ConfiguratioDbSource'` | any other `ConfigurationSource`, also one merged with `mergeSource()` |
| `'runtime'` | `set()`, `merge()` or `onLoad()`; also `process.env`, which `load()` writes with `set()` |
| `undefined` | nothing: `path` has no value |

- The last layer wins also when it set the value that was there already.
- An object answers the last layer that gave an object at `path`. A `set()` or `merge()` below it changes the answer of the key it wrote only, so an object that no layer gave as a whole answers `'default'`.
- An array is one value. When several layers fill it ([Arrays](#arrays)), the answer is the last one that added to it, and a path into the array answers the same. A `set()` of one element does not change it.
- A path below any other value that is no object, such as a string or `null`, answers for that value.
- What a [protocol](05-config-var-protocols.md) answers for a reference has the origin of the reference, and so has each key of an object it answers.
- It loads no lazy value: a [`ConfigVar`](05-config-var-protocols.md) answers the layer that holds it, and so does any path below it.
- It looks at the shared value only, not at the values of [configuration branches](11-configuration-branches.md).
- A refused `set()` or `load()` leaves the answers as they were. A `load()` that passes builds them anew.

## Important behaviour

- Merge rules for every source, `onLoad()` and `merge()`: objects merge deeply, scalars from the later source win. Arrays follow the rules under [Arrays](#arrays).
- `JsFileSource` and `JsonFileSource` both have `Order` `1`. Within one [layer](#arrays), the JSON value of a key wins over the JS value, even when the JS file is an environment file: `config/http.json` beats `config/http.prod.js`. An app JS file wins over a package JSON file.
- A module loaded from a file holds only the keys of the file. The file is logged at trace level (`Trying to load file ...`), not stored: [`originOf()`](#where-a-value-comes-from) names the layer, not the file.
- After boot, `set()`, `merge()`, `mergeSource()` and `load()` validate the modules they change. A refused change throws `InvalidConfiguration` and is not applied.
- `merge(path, value)` writes nothing when `path` holds no object yet. Use `set()` for a new key.
- The `system` section is not wrapped in a proxy: a `ConfigVar` anywhere under `system` is returned as the `ConfigVar` object, and so is one stored as an element of an array.
- Reading `configuration.get()` before `resolve()` finishes returns the partial tree; read config in your service's `resolve()` or later.

## Best practices

- Resolve the configuration first in your entry point (`await DI.resolve(Configuration)`), before any service that reads config.
- Read config through `@Config` or `get()` with a `defaultValue`, and register a schema with defaults for every module you own.
- Put derived values in the section's `configure()` hook, not in a service constructor.

## Patterns and antipatterns

```ts
// Don't: merge() into a key no source defines writes nothing
configuration.merge('featureFlags', { betaCheckout: true });

// Do
configuration.set('featureFlags.betaCheckout', true);
```

## Examples

### Boot an app with its own config directory

```ts sample
import { join } from 'path';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

async function main() {
  const configuration = await DI.resolve(Configuration, [
    {
      app: 'admin',
      appBaseDir: join(process.cwd(), 'apps'),
      cfgCustomPaths: [join(process.cwd(), 'deploy', 'config')],
    },
  ]);

  console.log(configuration.RunApp, configuration.get<string>('app.name'));
}

void main();
```

## Anonymous usage data

After the configuration resolves, `FrameworkConfiguration` starts an anonymous usage ping from `@spinajs/usage` once per process: a hashed project id and the installed `@spinajs/*` versions, at most once a day. It never delays startup. Turn it off for one app with:

```js
export default {
  system: {
    usage: { enabled: false },
  },
};
```

or for a process with `SPINAJS_USAGE_DISABLED=1` or `DO_NOT_TRACK=1`. It is already off in CI, when the app environment is `test` (`--env test`, `APP_ENV=test`, or `NODE_ENV=test` with neither of the others set), and inside test runners. Details: [docs/usage](../usage/README.md).

## Related

- [Config files](03-config-files.md): where the file sources look and in which order.
- [Schema validation](06-schema-validation.md): what `validate()` checks.
- [Manifest settings](12-manifest-settings.md): `system.manifest` and the code that reads the decision.
- [Replacing the configuration service](09-replacing-the-configuration-service.md): subclasses and custom implementations.
- [`@spinajs/di`](../di/README.md): `AsyncService`, lifetimes and child containers.
