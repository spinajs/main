# Build API

`spinajs build` is the usual way to write `app.manifest.json`. The functions behind it, `buildAppManifest` and `analyzePackage`, are for your own scripts, for packages that ship a manifest fragment, and for tests.

The package has no command of its own. The commands and their flags are in `@spinajs/cli`: [`build`](../cli/08-command-reference.md#build), [`doctor`](../cli/08-command-reference.md#doctor).

## How it works

1. `analyzePackage` reads the `tsconfig`, creates a TypeScript program and takes the source files under its `rootDir`. It never runs your code, never evaluates configuration and never starts the container.
2. The built-in steps and the [compiler plugins](06-compiler-plugins.md) of the package fill the [sections](02-extracted-sections.md) of a `ManifestFragment`.
3. `buildAppManifest` does this for the application, then reads the fragments its dependencies ship.
4. It merges them, dependencies first and the application last, so the application wins where the last registration wins at run time.
5. It computes the hash and writes the manifest.

## Build an application

```ts sample
import { buildAppManifest } from '@spinajs/compiler';
import { validateManifest } from '@spinajs/manifest';

export async function build(appRoot: string): Promise<boolean> {
  const { manifest, written } = await buildAppManifest({ appRoot, tsconfig: `${appRoot}/tsconfig.json` });
  const problems = [...validateManifest(manifest), ...manifest.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.message}`)];
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  process.stdout.write(`${written}: ${manifest.controllers.length} controller(s)\n`);
  return problems.length === 0;
}
```

> [!IMPORTANT]
> `buildAppManifest` writes the file even when it holds error diagnostics, and does not check it against the JSON Schema. `spinajs build` does both checks after the call; a script must do them itself. The boot skips the schema check for a manifest whose hash matches.

The options are a `BuildAppOptions`:

| Option | Meaning |
| --- | --- |
| `tsconfig`, `appRoot` | Required. The folder of `appRoot` holds the app's `package.json` |
| `out` | File to write. Default `<appRoot>/app.manifest.json` |
| `schemaDerivation` | `false` records types as text only. Default `true` |
| `effectiveDirs`, `defaultDirs`, `runAppRoot`, `requireAppDirs` | The app's directories, see [Directories of the app](#directories-of-the-app) |
| `buildEnv` | `APP_ENV` of the configuration the directories came from. The boot warns when it runs under another one |
| `globalRouteMiddlewares` | The value of `http.routes.middlewares`. The manifest gets the type names, and `withOptions: true` for an entry with options, never the options |
| `tenancyOrm` | The value of `tenancy.orm`. The manifest gets `isolation`, `column` and `rls` as `tenancyDefaults` |
| `policy` | The compiled policy, a `ManifestPolicy`: `{ ir, policyHash }`, or `{ problem }` when the file cannot be used ([AUTHZ011](diagnostics/AUTHZ011.md)). Absent gives [AUTHZ010](diagnostics/AUTHZ010.md) when the app has access rules |
| `policyFile` | Name of the policy file in those diagnostics. Default `authz.ir.json` |

The result is `{ manifest, written }`, where `written` is the absolute path of the file.

`app.outDir` and `packages[].outDir` are the compiled output folders, relative to their package. `packages[].fragment` is relative to `app.root`. `app.root` is absolute and `generatedAt` is a time; both are left out of the hash, so the hash is the same on every machine.

## Directories of the app

The runtime finds controllers, socket controllers, schedules, commands, migrations and workflows by scanning `system.dirs`. The compiler does not evaluate configuration, so the caller passes the directories as data (`AppDirs`).

| Option | Meaning |
| --- | --- |
| `effectiveDirs` | `system.dirs` by key, an `EffectiveDirs`: `{ controllers: ['/app/lib/controllers'], cli: […] }`. A class that a scan of them does not bring in is marked `mountedBy: 'di'` and reported as [CMP006](diagnostics/CMP006.md). Omitted: nothing is marked |
| `defaultDirs` | Directories that apply while a key of `effectiveDirs` is empty |
| `runAppRoot` | `<appBaseDir>/<app>`. The runtime adds a directory under it for every key, so [CMP008](diagnostics/CMP008.md) does not report those |
| `requireAppDirs` | Throw `NoAppDirs`, before anything is written, when the app has such classes and no directory lies in the app. `spinajs build` turns it into [CMP007](diagnostics/CMP007.md) |

See [The app's own classes](../manifest/README.md#the-apps-own-classes) for what the runtime does with the marks.

## Analyse one package

`analyzePackage` returns the `ManifestFragment` of one package and writes nothing.

```ts sample
import { writeFile } from 'node:fs/promises';
import { analyzePackage } from '@spinajs/compiler';

export async function buildFragment(packageRoot: string): Promise<void> {
  const fragment = await analyzePackage({ packageRoot, tsconfig: `${packageRoot}/tsconfig.json`, declaredDirsOnly: true });
  await writeFile(`${packageRoot}/lib/manifest.fragment.json`, `${JSON.stringify(fragment, null, 2)}\n`);
}
```

The options are an `AnalyzeOptions`:

| Option | Meaning |
| --- | --- |
| `tsconfig` | The `tsconfig` that lists the sources. Declaration files and files outside its `rootDir` are not analysed |
| `packageRoot` | Folder with the `package.json`. Every `source.file` is relative to it, with forward slashes |
| `schemaDerivation`, `effectiveDirs`, `defaultDirs`, `runAppRoot`, `requireAppDirs` | As above |
| `declaredDirsOnly` | For a package others depend on: list a controller, socket controller, schedule, command, migration or workflow only when its file is under a directory that the package's own `src/config` declares. Without a declared directory for a section, nothing of it is listed; a declaration the compiler cannot read lists everything. The runtime does not mount what is left out, such as an abstract base. Unlisted controllers go to `controllerBases`, so that a subclass elsewhere still inherits their routes |
| `plugins` | Run exactly these [plugins](06-compiler-plugins.md#test-a-plugin) instead of the installed ones |

The `package` member of the fragment:

| Member | Source |
| --- | --- |
| `name`, `version` | `package.json` |
| `entry` | `main` of `package.json` without a leading `./`, default `lib/index.js` |
| `outDir` | `compilerOptions.outDir` relative to `packageRoot`, default `lib` |
| `configFiles` | The built names of the files under `src/config` |

## Determinism

The same sources always give the same fragment. Files are read in path order, each section is sorted by `source.file`, `line` and `col`, and diagnostics are sorted the same way, those without a source first. Services found in several files are merged when `id`, `lifetime` and `condition` match, and their `registeredAs` lists are united.

## The fragment contract

A package takes part in an app manifest when it ships its fragment and names it in `package.json`:

```json
{
  "name": "my-package",
  "version": "1.0.0",
  "main": "lib/index.js",
  "spinajs": { "manifest": "lib/manifest.fragment.json" }
}
```

- A dependency without the field, or whose fragment file does not exist, is skipped silently.
- The copy that counts is the one the app root resolves: in its own `node_modules` or in one of a parent folder. A package installed only inside another package's `node_modules` is left out.
- A fragment that is not valid, or that another manifest version wrote, stops `buildAppManifest` with an error that names the file. Upgrade or rebuild that package.
- Rebuild the fragment on every build of the package. `spinajs doctor` reports an old one as [BLD001](diagnostics/BLD001.md).

### dependencyClosure

`dependencyClosure(root, ownName)` returns the sorted names of the installed packages the build looks at: `dependencies`, `optionalDependencies` and `peerDependencies`, followed transitively, plus the `devDependencies` of `root` itself. A package that is not installed is skipped. One without a fragment is followed, because it can depend on one that has a fragment.

The manifest may list more than a production install holds, because of the `devDependencies`. The runtime skips a listed package that is not installed.

## Important behaviour

- A name the compiler does not recognise is silent: the class or route is simply not in the manifest. Compare the manifest with what you expect, or look at the [manifest diff](../manifest/diff-and-ci.md).
- A framework base class counts by the package that declares it, not by its name. A class that extends your own `BaseController` is a controller only through its own route decorators ([CMP011](diagnostics/CMP011.md)).
- The compiler uses the TypeScript of `@spinajs/compiler-api` (`~5.9.0`), not the application's.

## In this repository

`node packages/compiler/scripts/report-diagnostics.mjs <packageDir> [--fail-on CODE,...]` lists the diagnostics of one framework package with a count per code and severity. It needs a `tsconfig.build.json`. It exits with 1 when a listed code occurs as a warning or an error, and with 2 on wrong usage. The published package does not contain it.

## Related

- [`spinajs build`](../cli/08-command-reference.md#build)
- [`@spinajs/manifest`](../manifest/README.md): the shape of the result and `mergeFragments`
- [Diagnostic codes](diagnostics/README.md)
