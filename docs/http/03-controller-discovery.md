# Controller discovery

`ControllerSource` services tell the `Controllers` loader which controller classes exist. Three ship with the package: a directory scan, a manifest reader and a DI registry reader. Add your own to mount controllers from a plugin manifest or a remote registry. `@MountWhen` mounts a controller on a condition, and `Controllers.add()` mounts one more controller after startup.

## How it works

1. `Controllers.getSources()` resolves `Array.ofType(ControllerSource)`: every class registered with `@Injectable(ControllerSource)`.
2. `Controllers.listControllers()` calls `getControllers()` on every source in parallel and flattens the results. Each entry is a `ClassInfo<BaseController>`: `name`, `type` and `file`.
3. It deduplicates by `type`. When two sources list the same class, the entry whose `file` is a real path wins over a sentinel such as `<di>` or `<dynamic>`; the cache needs the file to read parameter names and JSDoc.
4. It asks the [`@MountWhen`](#mounting-on-a-condition-mountwhen) condition of each typed entry and drops the entries whose condition returns `false`.
5. Entries without a `type` are kept, logged as a warning in `Controllers.resolve()`, and skipped.
6. `Controllers.resolve()` registers each type as `BaseController` and resolves them all; see [Controllers and routing](02-controllers-and-routing.md#how-it-works).

Sources only **discover**. They never create controller instances; DI does that in one pass.

### `FilesystemControllerSource`

1. Without a manifest, or in `off` mode, `@ListFromFiles('/**/!(*.d).{ts,js}', 'system.dirs.controllers')` lists every `.ts` and `.js` file (not `.d.ts`) under each directory in `system.dirs.controllers`.
2. The scan returns one entry per exported class of each file. A default-exported class counts as one export.
3. An export is a controller when its prototype extends `BaseController` or carries the route descriptor (`CONTROLLED_DESCRIPTOR_SYMBOL`). DTO classes and helpers in the same file are skipped; several controllers in one file are all found.

### `ManifestControllerSource`

1. It reads the effective manifest mode and manifest from `effectiveManifestOf(container)`. In `off` mode, or `prefer` without a registered manifest, it returns nothing; `require` without a manifest throws `ManifestMissing`.
2. Otherwise it returns the classes the manifest lists in `controllers`, re-sorted the way the directory scan orders files (`glob`'s locale-aware sort, not the compiler's code-unit order), so routes register in the same order in both modes. The manifest loads the controllers discovery finds: for the app, the ones a file under the `system.dirs.controllers` of its build exports, and for each package, the ones under the dirs that package's config declares. An app's other controllers stay listed with `mountedBy` and are skipped here, so they run only if a registration does (see [The app's own classes](../manifest/README.md#the-apps-own-classes)). An abstract base, or a package controller another source mounts (authz-http's explain route) is not listed. Each file goes through `manifestFileFor` (root containment and hash), and entries of a listed package that is not installed are skipped.
3. The same filter as the directory scan applies: only `BaseController` subclasses and classes with the route descriptor are kept.
4. With a manifest in effect `FilesystemControllerSource` never scans. In `require` mode it returns nothing; in `prefer` mode it lists the same manifest entries, and the loader deduplicates by type.

### `DiRegistryControllerSource`

1. It reads `DI.getRegisteredTypes(BaseController)`: every class registered with `DI.register(X).as(BaseController)` before `Controllers` resolves. No configuration key is needed.
2. The `file` of each entry is the `SourceFile` the route decorators captured at import, or `<di>` when no route decorator ran.

### Adding a controller at runtime

`Controllers.add(type)` mounts a controller after startup:

1. It returns at once when the type is already mounted.
2. It registers the type as `BaseController`, resolves it, and runs `Controllers.register()`.
3. The new router joins the shared controllers router, which already sits at a fixed place in the Express stack, so the new routes answer at once and stay before the 404 handler.
4. When resolving or registering fails, it unregisters the type and drops the cached `BaseController` list, then rethrows; a fixed retry registers cleanly. A `@MountWhen` condition that threw or rejected stays cached, so every later `add()` of that type rejects with the same error until the application restarts.

### Mounting on a condition: `@MountWhen`

`@MountWhen(condition)` mounts a controller only when `condition` (type `MountCondition`) returns `true`. The condition gets the container `Controllers` was resolved in (the root container of an application) and the `Configuration`, and may be async:

```ts
import { BaseController, BasePath, Get, MountWhen, Ok } from '@spinajs/http';

@BasePath('reports')
@MountWhen((_, config) => config.get<boolean>('app.reports.enabled', false))
export class ReportsController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([]);
  }
}
```

1. `Controllers` asks each condition once per boot and keeps the answer; `listControllers()`, `resolve()` and `add()` share it. The controllers a source lists are asked before any controller is created; `add()` asks a type it meets for the first time. A later configuration change neither mounts nor unmounts a controller until the application restarts.
2. A controller whose condition returns `false` is left out of `Controllers.Controllers` (and so out of the OpenAPI document `@spinajs/http-swagger` builds from the controllers; a document built from the manifest still lists its routes), registers no route, and is not created by `Controllers`: it exists only when something else registers it as `BaseController` (point 6) or resolves the class itself. `Controllers` logs `Controller <name> is not mounted: its @MountWhen condition returned false` at `info`.
3. `add()` of such a controller returns without registering it.
4. A condition that returns anything but a boolean fails the boot with `ControllerRegistrationException`; one that throws or rejects fails the boot with its own error. In `add()` either rejects the call.
5. A subclass inherits the condition; its own `@MountWhen` replaces it.
6. A controller registered as `BaseController` before `Controllers` resolves by anything other than `Controllers` (a `Bootstrapper`, `@Injectable(BaseController)` on the class) is created when `Controllers` resolves the list, even with a `false` condition; it is only left unmounted. Being registered, it is still read by `@spinajs/authz-http` at boot: by the unguarded-routes check, and by `AccessContributor`, which hands its `@Access` permissions to the authz domain's boot check, so an unknown permission there fails the boot.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `system.dirs.controllers` | `string[]` | not set | absolute directories | Directories `FilesystemControllerSource` scans, recursively. The lists of all packages and of the app are joined; the app's list does not replace the others. |

```ts
export default {
  system: {
    dirs: {
      // Point at the compiled output in production; .d.ts files beside it feed the controller cache.
      controllers: ['/app/dist/controllers'],
    },
  },
};
```

### Controllers of a package

The `@spinajs` packages ship their controllers through this key. The configuration file of the package adds its compiled controllers directory:

```ts title="packages/billing-http/src/config/billing-http.ts"
import { packageLibDirs } from '@spinajs/util';

export default {
  system: { dirs: { controllers: packageLibDirs('billing-http', 'controllers') } },
};
```

`packageLibDirs(name, path)` returns `lib/<path>` of `@spinajs/<name>` under two `node_modules` folders: the one of the workspace root (`WORKSPACE_ROOT_PATH`, else the working directory) and the one of its parent folder. A directory that does not exist is skipped. The app loads the package's configuration file by itself, so installing the package mounts its controllers.

The app loads configuration files only of packages in the `@spinajs` scope (see [Configuration files](../configuration/03-config-files.md)). For a package in another scope, choose one of these:

| Way | Where | Code |
| --- | --- | --- |
| The app lists the directory | configuration file of the app | `system: { dirs: { controllers: [resolve('node_modules/@acme/billing-http/lib/controllers')] } }`, with `resolve` from `node:path`. |
| The package registers each class | top level of the package's entry file, which the app imports | `DI.register(InvoicesController).as(BaseController)` |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ControllerSource` | Abstract class `ControllerSource` (an `AsyncService`); list `Array.ofType(ControllerSource)`, each a singleton; resolved by `Controllers.getSources()` and by the `http:controllers:cache` command | `FilesystemControllerSource`, `ManifestControllerSource`, `DiRegistryControllerSource` | `ExplainControllerSource` in `@spinajs/authz-http` (mounts a debug controller outside production only) | Add one with `@Injectable(ControllerSource)`. Remove one with `DI.unregister(FilesystemControllerSource)` before `Controllers` resolves, or override `Controllers.getSources()`. |
| Registered controller | `BaseController` list | none | any class | `DI.register(MyController).as(BaseController)` at module top level or in a `Bootstrapper`, before `Controllers` resolves. |

### `ControllerSource`: custom implementation

Implement `getControllers()` and return one `ClassInfo` per controller. Set `file` to the controller's source file so the [controller cache](21-controller-cache-and-cli.md) can read parameter names and JSDoc; take it from the descriptor the route decorators wrote. Register the source before `Controllers` resolves.

```ts sample
import { ClassInfo, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { BaseController, BasePath, CONTROLLED_DESCRIPTOR_SYMBOL, ControllerSource, Get, Ok } from '@spinajs/http';
import type { IControllerDescriptor } from '@spinajs/http';

@BasePath('reports')
export class ReportsController extends BaseController {
  @Get('monthly')
  public monthly() {
    return new Ok({ month: '2026-09', revenue: 1200 });
  }
}

@BasePath('beta')
export class BetaController extends BaseController {
  @Get('search')
  public search() {
    return new Ok({ engine: 'vector' });
  }
}

/** Mounts each controller only when its feature flag is on in configuration. */
@Injectable(ControllerSource)
export class FeatureFlagControllerSource extends ControllerSource {
  @Config('features', { defaultValue: {} })
  protected Features: Record<string, boolean>;

  public async getControllers(): Promise<ClassInfo<BaseController>[]> {
    const byFlag: Record<string, typeof BaseController> = {
      reports: ReportsController,
      beta: BetaController,
    };

    return Object.entries(byFlag)
      .filter(([flag]) => this.Features[flag] === true)
      .map(([, type]) => {
        const descriptor = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, type.prototype) as IControllerDescriptor | undefined;
        const ci = new ClassInfo<BaseController>();
        ci.name = type.name;
        ci.type = type as any;
        ci.file = descriptor?.SourceFile ?? '<di>';
        return ci;
      });
  }
}
```

Keep these controllers out of `system.dirs.controllers`, or the directory scan mounts them regardless of the flag. The same flag on the controller, `@MountWhen((_, config) => config.get<boolean>('features.reports', false) === true)`, needs no source and works for scanned controllers too; a source like this one suits a table of controllers kept in one place.

## Important behaviour

- A source with an empty or missing `system.dirs.controllers` lists nothing; that is not an error.
- `FilesystemControllerSource` imports every file it lists. Importing a controller file runs its decorators and registers anything it declares with `@Injectable`.
- A controller listed only as `<di>` or `<dynamic>` gets parameter names from `Function.prototype.toString()` and no JSDoc documentation.
- `Controllers.Controllers` (a `Promise` of the merged list) is computed once and cached; `@spinajs/http-swagger` reads it. Controllers added later with `add()` are not in it.
- The `http:controllers:cache` command uses the same sources; see [Controller cache and CLI](21-controller-cache-and-cli.md).

## Best practices

- Ship the controllers of a package with [`system.dirs.controllers`](#controllers-of-a-package) in the package's configuration, so the app does not list the directory. Use `DI.register(MyController).as(BaseController)` for a single class that no directory holds.
- Put a condition on the controller with `@MountWhen` when its mounting depends on configuration or a service. Reach for a custom source when the list of controllers itself is kept elsewhere: a table in one place, as in the sample above, or a debug route mounted outside production, as the explain route of `@spinajs/authz-http` does.
- Ship the `.d.ts` files next to the compiled controllers; the cache parses them.

## Patterns and antipatterns

```ts
// Don't: a source that builds instances; Controllers resolves types itself and the instance is ignored.
public async getControllers() {
  const ci = new ClassInfo<BaseController>();
  ci.instance = await DI.resolve(ReportsController);
  return [ci];
}

// Do: return the type and its source file.
public async getControllers() {
  const ci = new ClassInfo<BaseController>();
  ci.name = ReportsController.name;
  ci.type = ReportsController;
  ci.file = descriptor?.SourceFile ?? '<di>';
  return [ci];
}
```

## Examples

### Mount a plugin controller after startup

```ts sample
import { DI } from '@spinajs/di';
import { BaseController, BasePath, Controllers, Get, Ok } from '@spinajs/http';

@BasePath('plugins/weather')
export class WeatherPluginController extends BaseController {
  @Get('today')
  public today() {
    return new Ok({ city: 'Gdansk', celsius: 14 });
  }
}

export async function enableWeatherPlugin() {
  const controllers = await DI.resolve(Controllers);

  // Idempotent: a second call does nothing. GET /plugins/weather/today answers at once.
  await controllers.add(WeatherPluginController);
}
```

## Related

- [Controllers and routing](02-controllers-and-routing.md): what happens to the listed controllers.
- [Controller cache and CLI](21-controller-cache-and-cli.md): why `file` matters.
- [Configuration files](../configuration/03-config-files.md): which files an app loads and how `system.dirs` lists are joined.
- [`@spinajs/reflection`](../reflection/README.md): `@ListFromFiles`, used by the directory scan.
- [`@spinajs/di`](../di/README.md): `Array.ofType`, `ClassInfo` and `Bootstrapper`.
