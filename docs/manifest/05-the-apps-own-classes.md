# The app's own classes

`spinajs build` checks the app's controllers, socket controllers, schedules, CLI commands, migrations and workflows against the `system.dirs.*` the app runs with. A class discovery never loads is not loaded from the manifest in [`prefer` or `require` mode](04-runtime-modes.md#modes) either.

## What the build checks

These six are the sections discovery scans; models and queue messages have no `system.dirs` scan and stay as they are. Workflows are found by a scan of `system.dirs.workflows` in every manifest mode, so the manifest loads none and lists no `scanFiles` for them; their `mountedBy` marks what that scan does not load.

1. The CLI boots `Configuration` and reads `system.dirs`. That value holds the app's config for this `APP_ENV` and the dirs `--app`, `--apppath` and `--config-path` add. An empty `system.dirs.migrations` falls back to the dirs the orm scans in that case (`defaultMigrationDirs()`).
2. It hands them to the compiler as data (`buildAppManifest({ effectiveDirs, defaultDirs, requireAppDirs })`); the compiler never evaluates config. Each dir maps back to the sources through the `tsconfig` `outDir` and `rootDir`, so `lib/controllers` becomes `src/controllers`. A dir above the `outDir` or the `rootDir` covers all sources. A dir outside the app, such as a package's, or one with no source folder behind it, maps nothing.
3. A scan imports every file under a section's dirs, at any depth. Each section then has its own rule for what that brings in, and the build applies it:

| Section | What discovery serves |
| --- | --- |
| Controllers, CLI commands | A class a file under the dirs **exports at runtime**, wherever it is declared. A barrel, `export *` and `export const Served = X` count, with the module rules for a name collision: a local export wins over a star, and two stars with different classes export neither. A non-exported class does not count, and neither do the forms that emit nothing: `export type { X }`, `export type *`, `export { type X }`, and `export { X }` of an `import type` |
| Schedules, socket controllers, migrations, workflows | A class in **any file that import loads**: under the dirs, or reached from there by an import that survives compilation. These register themselves as their module is evaluated, so an export is not needed. An import used only as a type is elided, and brings nothing in |

File names count too, as in a scan. Every section but migrations matches `.ts` and `.js` files that are not `.d`, so a `.json` or `.mts` file under a dir is not scanned. A migrations dir also matches `.mts`, `.cts`, `.mjs` and `.cjs` files. Its file must have a name with no dot, or one ending in `.<env>` compared literally with the normalized `APP_ENV`, whatever the rest looks like: `legacy.old.ts`, `helper.util.ts` and `Foo_2026_07_29_10_00_00.test.ts` belong to environments called `old`, `util` and `test`. The environment is known only at boot, so the manifest applies that test there, to entries and scan files alike, and such a file stays out of every other environment. A migration that only a tagged file imports gets `mountedBy`, because it must not load in the others.

## Classes discovery does not serve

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
| `FilesystemControllerSource`, `listFromManifest` (socket controllers, schedules, commands, migrations) | Skipped: this is what keeps the class unloaded |
| `ManifestControllerMetadata`, the runtime type fill, request validation, socket contracts | Read: a route a registration serves is typed and validated as any other |
| `spinajs doctor` | Read: a route a registration serves must stay guarded, so its rules report these too |
| `generate:openapi`, `generate:client`, `generate:asyncapi` | Left out: nothing static can tell that the registration runs. The Swagger UI of `@spinajs/http-swagger` lists what is really mounted, so it shows a class that is served |
| `manifest:diff` | Left out of routes, migrations and the other contract sections, so a change to such a route is not reported there, and moving a registered class out of the dirs shows as a breaking removal. A change to its permissions is reported, not breaking, and marked as conditional |

## When no dir applies

What the build does depends on whether the config it read names any folder of the app:

| Case | Result |
| --- | --- |
| Some section's configured dirs map into the app | The config was read. A section with no dir is empty: its classes get `mountedBy`, each with `CMP006` |
| No configured dir of any section maps into the app, and the app has at least one class in the six sections | The build stops with `CMP007`, exit code 1, and writes nothing, naming what it searched. The orm's default migration dirs do not count: they exist without any config. Usual causes: `lib/config` is not compiled, the build runs from another folder, or it lacks the `--app`, `--apppath` or `--config-path` the app runs with |
| The same, with `--allow-no-dirs` | For an app that really declares no dirs. The build goes on and every class except those under the default migration dirs gets `mountedBy`: nothing loads from the manifest, as nothing loads in discovery |
| No class in the six sections | Nothing to filter, so the build goes on: a config-only app of framework packages needs no dirs |

## Build with the config of the deployment

**The manifest reflects the config of the build's `APP_ENV`.** A config file of another environment (`*.prod.js`) that adds a dir counts only in a build under that environment. Run `spinajs build` with the `APP_ENV` (or `--env`) and the `--app`, `--apppath` and `--config-path` of the deployment, after compiling: the CLI reads `lib/config`, not `src/config`.

The build records the `APP_ENV` it ran under as `buildEnv` (omitted by a build without configuration). At boot in `prefer` and `require`, a running `APP_ENV` that differs from it logs one warning naming both, with the advice to rebuild; `off` and a manifest without `buildEnv` stay silent. It is only a warning: the dirs may be the same in every environment, and a staging image promoted to production is legitimate. `buildEnv` is part of the manifest hash and `MANIFEST_VERSION` stays 2.

**Run it from the folder the app runs from.** `system.dirs` is usually computed from `process.cwd()`, so the build warns with `CLI001` when that is not the `tsconfig` folder. It is a warning and not a refusal, because an app that runs from its build folder gets the right dirs only from there. A configured dir of the app with no source folder behind it gets `CMP008`, so a partly wrong working directory shows as more than per-class warnings. Paths are compared physically, so a release folder behind a symlink maps either way, and `manifest.app.root` holds the physical path. A manifest carried from one release folder to the next keeps pointing at the old one while that folder exists: set `SPINAJS_MANIFEST_ROOT` in such a layout.

**The CLI sees only what it can read.** `--app`, `--apppath` and `--config-path` stand in for the `app`, `appBaseDir` and `cfgCustomPaths` options. A value an app sets only in code (those options passed to `FrameworkConfiguration`, `configuration.set()`, a `Configuration` subclass) does not reach the build: pass the matching option, or put the value in a config file.

A direct call of `buildAppManifest` without `effectiveDirs` marks nothing.

## Related

- [`CMP006`](../compiler/diagnostics/CMP006.md), [`CMP007`](../compiler/diagnostics/CMP007.md), [`CMP008`](../compiler/diagnostics/CMP008.md): the diagnostics of this check.
- [Reading a manifest](02-reading-a-manifest.md#entries-the-app-really-uses): skip entries with `mountedBy` in your own code.
