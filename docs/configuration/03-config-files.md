# Config files

`JsFileSource` loads `.js` and `.cjs` config modules; `JsonFileSource` loads `.json` files. Both search the same list of directories: your project, every installed `@spinajs` package, the app directories and your custom paths. Both extend `BaseFileSource`, which you subclass to read another file format.

## How it works

1. **Construction.** `FrameworkConfiguration.loadSources()` resolves each source with `[RunApp, CustomConfigPaths, AppBaseDir, Env]`. The `BaseFileSource` constructor:
   1. sets `process.env.WORKSPACE_ROOT_PATH` to the nearest ancestor of the working directory whose `node_modules/@spinajs` is not empty, up to the workspace root, when the variable is unset;
   2. builds `ProjectDirs`, the app's own directories of the search list below; the package directories join it in `CommonDirs` on first use, and never with a manifest;
   3. sets `BasePath` to the nearest ancestor of the working directory that has a `node_modules` folder, or the working directory itself.
2. **`LoadLayers(configuration)`** reads the environment with `getEnvironment(configuration)` (see [Environments](02-environments.md)), then calls `loadFileLayers()` with two passes:
   1. common files: `**/!(*.*).{cjs,js}` or `**/!(*.*).json`, file names with no dot before the extension;
   2. environment files: `**/*.<env>.{cjs,js}` or `**/*.<env>.json`.

   The files of [branch folders](#branch-folders) follow, in the same two passes.
3. **`loadFileLayers(extensions, callback)`** resolves relative directories against `BasePath`, globs each directory recursively, removes duplicate paths, runs `callback` on each file in parallel and deep-merges the results in directory order. A module's `default` export is used when present. `configFiles()` tags each file: a package config file goes to the `packages` layer and concatenates its arrays, any other file goes to the `app` layer and replaces them (see [Arrays](01-configuration-service.md#arrays)).
4. **Per file.** `JsFileSource` imports the module with `DI.__spinajs_require__()`, calls `onConfigLoad(cfg)` when the exported object has one and uses the returned object. `JsonFileSource` reads and parses the file. Neither adds keys to the loaded objects.
5. The configuration joins the `packages` layers of the file sources next to each other, whatever the format, merges that over the tree, then merges each `app` layer on top: the JS files, then the JSON files. `Load(configuration)` gives one source's layers merged, for `mergeSource()`.

A file that fails to import or parse fails the load. `Load()` rejects with an `InvalidConfiguration` whose message names the file and the original error; the original error is its `cause`. `DI.resolve(Configuration)` rejects with it, so the application does not start on a half-loaded configuration. A reload (`configuration.load()`) throws the same error and keeps the tree it had.

## Search directories

In merge order within a [layer](01-configuration-service.md#arrays); rows 1 and 2 are the package layer, the others the app layer. Later directories win for scalars, and every app file wins over every package file:

| # | Directory | When |
| --- | --- | --- |
| 1 | `<dir>/node_modules/@spinajs/*/lib/config` for every ancestor `<dir>` of the working directory that has `node_modules`, nearest first, up to the workspace root | always |
| 2 | `<WORKSPACE_ROOT_PATH>/node_modules/@spinajs/*/lib/config` | when `WORKSPACE_ROOT_PATH` is set or detected |
| 3 | `<cwd>/src/config` | always |
| 4 | `<cwd>/lib/config`, `<cwd>/dist/config`, `<cwd>/build/config`, `<cwd>/config` | always |
| 5 | `<appBaseDir>/<app>/config` | when `app` and `appBaseDir` are set |
| 6 | `<cwd>/apps/<app>/config`, `<cwd>/dist/apps/<app>/config`, `<cwd>/lib/apps/<app>/config`, `<cwd>/build/apps/<app>/config` | when `app` is set |
| 7 | each `cfgCustomPaths` entry; relative ones resolve against `BasePath` | when set |

The workspace root is the nearest ancestor, the working directory included, whose `package.json` declares `workspaces` or that holds a `pnpm-workspace.yaml`. Directories above it belong to another project and are not searched, so a checkout nested in another one (a git worktree inside the main checkout) does not load the outer checkout's packages. Without a workspace root the search goes up to the filesystem root.

A directory that does not exist is skipped. A file reached through more than one directory (a workspace package is also reached through its `node_modules` symlink) loads once, at the last place it is reached.

## Branch folders

`branches/<kind>/<id>/` directly in an app config dir (rows 3-7 above) holds the config files of the [configuration branch](11-configuration-branches.md) `<kind>:<id>`, at any depth below it, with the same file patterns and environment suffixes as shared files:

```
config/
  mail.json                      shared
  branches/
    tenant/acme/mail.json        tenant:acme
    tenant/acme/mail.prod.json   tenant:acme when APP_ENV is prod
    region/eu/mail.js            region:eu
```

A branch file has the shape of a shared one. The source loads branch files after every shared file of its format, the plain files before the environment files, into `$branches`; a folder file wins over a `$branches` key written in a shared file of the same format. The shared search skips `branches/` of an app dir. Package config dirs have no branch folders. The folder name is `branches` exactly, on every platform: `Branches/` is an ordinary shared folder, also on a case-insensitive file system.

A file directly in `branches/` or `branches/<kind>/`, or a folder name that makes no lower-case branch name (`Tenant/acme`), fails the load with `InvalidConfiguration` naming it.

## With a manifest

In a build without decorator metadata, `Configuration.resolve()` also imports the classes that `manifest.classProperties` names, before it returns (see [Building without decorator metadata](../manifest/06-building-without-decorator-metadata.md)).

When the effective `system.manifest.mode` is `prefer` or `require` and a manifest is loaded (see [the manifest runtime](../manifest/04-runtime-modes.md#runtime)), rows 1 and 2 are replaced by the config files the manifest lists for each `@spinajs/*` package (`packages[].configFiles`), at the same position and in the same order the glob gives: packages installed in a nearer `node_modules` first, then by name. Every other row, the deduplication and the merge are unchanged, so the result is the configuration the `node_modules` walk gives.

The compiler lists every package of the app's installed dependency closure, transitive dependencies included (see [the fragment contract](../compiler/01-build-api.md#the-fragment-contract)). The two modes still differ in these cases:

- **Installed but not depended on.** The walk loads every `@spinajs/*` package under `node_modules`, also one only another workspace member pulled in. The manifest lists only what the app's `dependencies`, `devDependencies`, `optionalDependencies` and installed `peerDependencies` reach. In a monorepo, where the root `node_modules/@spinajs` holds every workspace package, the walk loads far more than the app uses.
- **Listed but not installed.** The manifest lists what the build install held; the run-time install can hold less (`npm prune --omit=dev`, an absent optional peer). Such a package is skipped with a debug line, like the walk does. In `require` mode a missing direct `dependency` of the app is an error instead.
- **The same package at two levels.** The walk loads the config of both copies. The manifest lists the copy that resolves from the app root.
- **`onConfigLoad` and the switch.** The switch (see [One switch](../manifest/04-runtime-modes.md#one-switch)) reads `system.manifest` from the app's own config files before any other file loads, and imports a JS file without running its `onConfigLoad`. A `system.manifest` that only the hook returns does not turn the manifest on or off; set it in the exported object or in `SPINAJS_MANIFEST_MODE`. The file sources later load the same files with the hook, as without a manifest.
- **Hoisting-root detection still walks.** With `WORKSPACE_ROOT_PATH` unset, the `WORKSPACE_ROOT_PATH` detection (step 1.1 under [How it works](#how-it-works)) runs in manifest mode too, before any config file is imported, so package configs build the same paths in both modes. It checks every ancestor up to the workspace root for `node_modules` and reads each `node_modules/@spinajs` until one is not empty. It does not glob the package config dirs. Set `WORKSPACE_ROOT_PATH` (in a container image, for example) to skip it.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `WORKSPACE_ROOT_PATH` (environment variable) | `string` | detected hoisting root | absolute path | Root of an npm / yarn workspace. Package configs build their own paths from it (`${WORKSPACE_ROOT_PATH ?? cwd}/node_modules/@spinajs/<pkg>/...`), with `packageLibDirs()` of `@spinajs/util`. An explicit value is never overwritten. |
| `--app`, `--apppath`, `--config-path`, `cfgCustomPaths` | see [Configuration service](01-configuration-service.md#configuration) | | | Add directories 5 to 7. |

A config module is a plain object, as a default export or as CommonJS exports:

```js title="config/http.js"
export default {
  http: {
    port: 8080,
    cors: { origins: ['https://app.example.com'] },
  },
};
```

```js title="config/http.cjs"
module.exports.http = { port: 8080 };
```

The exported object may have an `onConfigLoad` function. It runs before the merge and returns the object to merge. Put it on the default export: an `export function onConfigLoad` next to a default export is not called.

```js title="config/build.js"
export default {
  build: { startedAt: null },
  async onConfigLoad(cfg) {
    return { ...cfg, build: { startedAt: new Date().toISOString() } };
  },
};
```

A package config points `system.dirs` at its own build with `packageLibDirs(pkg, path)` of `@spinajs/util`, where `pkg` is the package name without the `@spinajs/` scope. It returns two paths, `<root>/node_modules/@spinajs/<pkg>/lib/<path>` and the same one directory up (for a process started from an app or build folder), where `<root>` is `WORKSPACE_ROOT_PATH`, else the working directory. Node only. A package in another scope lists its paths itself.

```ts title="src/config/my-package.ts"
import { packageLibDirs } from '@spinajs/util';

export default {
  system: { dirs: { cli: packageLibDirs('my-package', 'cli') } },
};
```

`defaultMigrationDirs(cwd?)` returns the dirs `FilesystemMigrationSource` of `@spinajs/orm` scans while `system.dirs.migrations` is empty: `migrations` under `src`, `lib`, `dist`, `build` and the working directory.

`mergeConfig(target, source, arrays)` is the merge the sources use (`concat`, or `replace` except for the paths in `COMPOSED_CONFIG_ARRAYS`, which `isComposedConfigArray(path)` checks). `merge(to, from)` and `mergeArrays` are exported too: `merge` deep-merges in place and unions arrays; `mergeArrays` is a `_.mergeWith` customizer that concatenates arrays.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| JS file source | `ConfigurationSource`, singleton (`@Injectable(ConfigurationSource)`), `Order` 1 | `JsFileSource` | none | Subclass `BaseFileSource`; or remove it with `DI.unregister(JsFileSource)` before the configuration resolves. |
| JSON file source | `ConfigurationSource`, singleton (`@Injectable(ConfigurationSource)`), `Order` 1 | `JsonFileSource` | none | Same as above. |
| File source base | abstract class `BaseFileSource` | none | `JsFileSource`, `JsonFileSource` | Extend it for another format; override `Order` and `getEnvironment()` as needed. |
| Module loader | `__module_loader__` DI value, read by `DI.__spinajs_require__()` | `import()` | any `{ load(path) }` | Register to load config modules in a bundled build. See [`@spinajs/di`](../di/README.md). |

### BaseFileSource: custom file format

Subclass `BaseFileSource` to load a format the framework does not read: YAML, TOML, `.env` files. You get the full search list and the environment handling; you write only the parser.

| Member | Kind | Use |
| --- | --- | --- |
| `Load(configuration)` | abstract, from `ConfigurationSource` | Call `this.load()` for the common and the environment pattern, merge the two. |
| `LoadLayers(configuration)` | optional | Return `this.loadFileLayers([common, env], callback)` to join the file sources' layers, so the package files of your format stay below the app. It returns `ConfigLayers`, `{ packages, app }`; `flattenLayers(layers)` merges the two for `Load()`. A source without it merges as a plain source, in `Order`. |
| `load(extension, callback)` | protected | Globs `extension` under every search directory into one tree; `callback(file)` returns a promise of the parsed object. A rejected promise fails the load, and with it the boot. |
| `loadFileLayers(extensions, callback)` | protected | The same for several passes, keeping the `packages` and `app` layers apart. |
| `getEnvironment(configuration)` | protected | Returns the normalized environment name. |
| `Order` | getter, `1` | Override to load before or after the other sources. |
| `CommonDirs`, `BasePath` | protected fields | Read or extend the search list in your constructor, or override the `CommonDirs` getter. Without a manifest, a directory that is a package config dir counts as a package, any other as the app. |
| `BaseFileSource.ensureWorkspaceRoot()` | public, static | Sets `WORKSPACE_ROOT_PATH` as step 1.1 does. The configuration calls it for you; a tool that imports package config files on its own calls it first. |

The boot calls `LoadLayers()` of a file source, not `Load()`. A subclass of `JsFileSource` or `JsonFileSource` that overrides `Load()` alone changes nothing at boot, and a warning names it. Override `LoadLayers()`.

Register the subclass under `ConfigurationSource` before the configuration resolves. A constructor you add must accept the four source arguments (`RunApp`, `CustomConfigPaths`, `appBaseDir`, `Env`) and pass them to `super`.

```ts sample
import { readFileSync } from 'fs';
import { basename } from 'path';
import { DI, Injectable } from '@spinajs/di';
import { BaseFileSource, Configuration, ConfigurationSource, IConfigLike } from '@spinajs/configuration';

/** Loads `KEY=value` files: `config/mail.env` becomes `{ mail: { KEY: 'value' } }`. */
@Injectable(ConfigurationSource)
class DotEnvFileSource extends BaseFileSource {
  // after JsFileSource and JsonFileSource, so .env values win
  public get Order() {
    return 2;
  }

  public async Load(configuration: Configuration): Promise<IConfigLike> {
    const env = this.getEnvironment(configuration);
    const parse = (file: string) => {
      const section = basename(file).split('.')[0];
      const values: Record<string, string> = {};
      for (const line of readFileSync(file, 'utf-8').split(/\r?\n/)) {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
        if (match) values[match[1]] = match[2];
      }
      const result: Record<string, unknown> = { [section]: values };
      return Promise.resolve(result as IConfigLike);
    };

    const common: Record<string, unknown> = await this.load('!(*.*).env', parse);
    const specific: Record<string, unknown> = await this.load(`*.${env}.env`, parse);
    for (const [section, values] of Object.entries(specific)) {
      common[section] = { ...(common[section] as object), ...(values as object) };
    }
    return common as IConfigLike;
  }
}

async function main() {
  // config/mail.env holds SMTP_HOST=smtp.example.com
  const configuration = await DI.resolve(Configuration);
  console.log(configuration.get<string>('mail.SMTP_HOST'));
}

void main();
```

`@Injectable(ConfigurationSource)` registers the class when its module is imported. Import the module before the first `DI.resolve(Configuration)`.

## Important behaviour

- Files load in two passes: every common file, then every environment file, once for the package layer and once for the app layer. A common file in your project wins over an environment file in a package directory.
- The JSON files of the app merge after all its JS files, so `config/db.json` wins over `config/db.prod.js`. Keep one section in one format.
- A file whose name has a dot before the extension (`my.settings.js`) is not a common file. It loads only when the environment is named after its second part (`settings`).
- Directories are globbed recursively: `config/nested/db.js` loads like `config/db.js`. The directory structure does not change the config keys; only the exported object does.
- A config module that throws on import or in `onConfigLoad`, or a JSON file with a syntax error, stops the boot with `InvalidConfiguration`, for example `Cannot load configuration file /app/dist/config/http.js: Unexpected token`. Every file found in a search directory must load; there is no option to skip a broken one. Remove a file you do not want loaded.
- `WORKSPACE_ROOT_PATH` is detected once per source construction and written to `process.env`. In a workspace, without it, package configs build paths under the app package that do not exist.
- The ancestor walk (row 1 and the `WORKSPACE_ROOT_PATH` detection) stops at the workspace root, but an explicit `WORKSPACE_ROOT_PATH` is searched wherever it points (row 2). In a nested checkout, leave it unset or point it at the inner checkout, or the outer packages load again.
- A project with neither `workspaces` nor `pnpm-workspace.yaml` walks up to the filesystem root. Inside another project's tree it loads that project's `@spinajs` package configs; add a `pnpm-workspace.yaml` or a `workspaces` entry to stop the walk.
- The sources are singletons: the constructor arguments (`app`, paths, `Env`) are read when a source is first resolved in a container.
- A `.js` config module runs as code at boot. Keep it free of side effects other than building the object; put setup in a [`configure()` hook](01-configuration-service.md#configure-hooks). Do not import app modules from a config file so that the `spinajs` bin sees them (an ORM driver, models): list them in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration).

## Best practices

- Put shared values in `config/<module>.js` and per-environment values in `config/<module>.<env>.js`; one top-level key per file, named like the file.
- Keep secrets out of files: use a protocol string such as `aws-secrets://...` (see [Config var protocols](05-config-var-protocols.md)) or `process.env`.
- In tests, point `cfgCustomPaths` at a fixtures directory instead of changing the working directory.

## Patterns and antipatterns

```js
// Don't: list only the entry you add; the app's array replaces the package's, so the package's 'en' is gone
export default { intl: { locales: ['pl'] } };

// Do: list the whole array
export default { intl: { locales: ['en', 'pl'] } };
```

## Examples

### Load configs from a deployment directory in tests

```ts sample
import { join } from 'path';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

async function main() {
  const configuration = await DI.resolve(Configuration, [
    { cfgCustomPaths: [join(process.cwd(), 'test', 'fixtures', 'config')] },
  ]);

  console.log(configuration.get('db.DefaultConnection'));
}

void main();
```

## Related

- [Environments](02-environments.md): what `<env>` is.
- [Custom configuration sources](04-custom-configuration-sources.md): sources that do not read files.
- [Configuration service](01-configuration-service.md): merge rules and the boot order.
- [Manifest settings](12-manifest-settings.md): how the manifest is chosen, and `projectConfigDirs()`.
