# Manifest settings

At boot the configuration decides whether the app reads `app.manifest.json` or scans directories, and registers that decision in the container. This page is for code that needs the decision: a package that replaces a directory scan, a host that embeds the manifest, a tool. What each mode does to an app is on the [manifest pages](../manifest/04-runtime-modes.md).

## How it works

1. `ManifestConfigurationSource` (`Order` `0`) loads before the file sources and settles the mode and the file. The environment wins, then the app's own config files, then the defaults (see [One switch](../manifest/04-runtime-modes.md#one-switch)).
2. It registers the settings under `MANIFEST_SETTINGS`. If a manifest was loaded, it registers it under `MANIFEST`.
3. Settings that already sit in the registry of the configuration's own container win over step 1, together with their manifest. A host or a test decides this way.
4. The file sources read package config files from the manifest's list instead of `node_modules` (see [With a manifest](03-config-files.md#with-a-manifest)).
5. After the sources and `onLoad()`, `system.manifest` in the tree is set to the decided values. A value from any other source has no effect.
6. At the end of `resolve()` the configuration imports the property types the manifest records and [checks them](#property-type-checks).

An unknown mode rejects the resolve. An unknown key under the app's `system.manifest` is logged as a warning and dropped. A manifest built under another `APP_ENV` than the running one is used, with a warning.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.manifest.mode` | `string` | `'off'` | `off`, `prefer`, `require` | Whether the app reads the manifest. `SPINAJS_MANIFEST_MODE` overrides it. |
| `system.manifest.path` | `string` | `'app.manifest.json'` | a path, relative to the working directory | The manifest file. `SPINAJS_MANIFEST` overrides it. |

Set them in a config file of the app, in the exported object. A value that only `onConfigLoad` returns is not seen.

## Read the decision

| Function | Returns | Use it when |
| --- | --- | --- |
| `activeManifestOf(container)` | The manifest, or `undefined` when the mode is `off`, nothing decided one, or no manifest was found | You read entries from the manifest and scan otherwise |
| `effectiveManifestOf(container)` | `{ settings, manifest }` (`EffectiveManifest`), or `undefined` when nothing decided. Throws `ManifestMissing` when the mode is `require` and no manifest is registered | You must refuse to run without the manifest in `require` |
| `manifestSettingsOf(container)` | `{ mode, path }` (`ManifestSettings`), or `undefined` when nothing decided | You need the mode alone |
| `bootedManifestOf(container)` | `{ mode, hash }` (`BootedManifest`); `hash` is `null` without a manifest. Never throws | You report what the app runs, as a health endpoint does |
| `manifestOf(container)` | The registered manifest, whatever the mode | You compare or inspect it. Do not load classes from it: the mode may be `off` |

Each function asks the container and then its ancestors, so a child container finds the decision of its app. Before the configuration resolves there is none.

A package that loads files uses the manifest when there is one, and its scan otherwise:

```ts sample
import type { IContainer } from '@spinajs/di';
import { activeManifestOf } from '@spinajs/configuration';
import { loadsFromManifest, manifestFileFor } from '@spinajs/manifest';

export function commandFiles(container: IContainer, scan: () => string[]): string[] {
  const manifest = activeManifestOf(container);
  if (!manifest) return scan();

  return manifest.commands.filter(loadsFromManifest).map((command) => manifestFileFor(command, manifest, process.cwd()));
}
```

`loadsFromManifest` and `manifestFileFor` are described in [Reading a manifest](../manifest/02-reading-a-manifest.md).

## Decide it from a host

A program that ships its manifest in another way registers both values before the configuration resolves. Use the container the configuration is resolved in: a decision in an ancestor does not stop the source.

| Function | Effect |
| --- | --- |
| `registerManifestSettings(container, { mode, path })` | Registers the decision, and the resolver that answers property types from the manifest |
| `registerManifest(container, manifest)` | Registers the manifest. It is used as it is: neither its hash nor its schema is checked |

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, registerManifest, registerManifestSettings } from '@spinajs/configuration';
import type { Manifest } from '@spinajs/manifest';

export async function boot(embedded: Manifest) {
  registerManifest(DI.RootContainer, embedded);
  registerManifestSettings(DI.RootContainer, { mode: 'require', path: 'app.manifest.json' });

  return DI.resolve(Configuration);
}
```

`SPINAJS_MANIFEST_MODE` and the config files do not change a decision made here. In a test, use `withManifest(manifest, mode)` of [`@spinajs/testing`](../testing/01-create-test-app.md), which also cleans up.

## Property type checks

An app compiled without decorator metadata takes the types of its `@Autoinject()` properties from the manifest. When `resolve()` ends, the configuration imports those types and checks every property decorated so far. A property the manifest cannot type fails the boot in `require` with a `ResolveException` that names all of them. In `prefer` each one is logged once. [Building without decorator metadata](../manifest/06-building-without-decorator-metadata.md) lists the cases.

A package that imports classes after the configuration resolved repeats the check before it resolves them. `checkPendingProperties(container)` does nothing when the app runs without a manifest.

```ts sample
import { pathToFileURL } from 'node:url';
import type { Class, IContainer } from '@spinajs/di';
import { checkPendingProperties } from '@spinajs/configuration';

export async function loadPlugins(container: IContainer, files: string[]): Promise<unknown[]> {
  const modules = (await Promise.all(files.map((file) => import(pathToFileURL(file).href)))) as Array<{ default: Class<object> }>;
  checkPendingProperties(container);

  return Promise.all(modules.map((module) => container.resolve(module.default)));
}
```

## The app's config directories

`projectConfigDirs(cwd, runApp?, appBaseDir?, customPaths?)` lists the app's own config directories in merge order, rows 3 to 7 of [Search directories](03-config-files.md#search-directories). It adds no package directory and does not check that a directory exists. Custom paths come back as given, so resolve relative ones yourself. Use it in a tool that must find the app's config files without booting the app.

```ts sample
import { existsSync } from 'node:fs';
import { projectConfigDirs } from '@spinajs/configuration';

console.log(projectConfigDirs(process.cwd(), 'admin').filter((dir) => existsSync(dir)));
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| Manifest decision | `ConfigurationSource`, singleton, `Order` `0` | `ManifestConfigurationSource` | Do not subclass it to set the mode: [register the decision](#decide-it-from-a-host). Without the source, `activeManifestOf()` returns `undefined` and the app scans. |
| Settings | `MANIFEST_SETTINGS` value | registered at boot | `registerManifestSettings()` |
| Manifest | `MANIFEST` value; its key is `MANIFEST_TOKEN` of `@spinajs/manifest` | registered at boot | `registerManifest()` |

These names are exported by `@spinajs/configuration`, not by its [browser entry](10-browser-configuration.md).

## Related

- [Runtime modes](../manifest/04-runtime-modes.md) of `@spinajs/manifest`: the file, the modes and what changes when you switch one on.
- [Deploying a manifest-built app](../manifest/deploying.md): images, bundles and environment variables.
- [Config files](03-config-files.md#with-a-manifest): package config files with a manifest.
- [Configuration service](01-configuration-service.md): where the decision falls in the boot order.
