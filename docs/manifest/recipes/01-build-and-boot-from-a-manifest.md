# Build a manifest and boot from it

Without a manifest, every boot scans `system.dirs` for controllers, migrations, schedules and commands, walks `node_modules/@spinajs/*` for config files and parses `.d.ts` files with `typescript`. `spinajs build` reads your code once and writes what it finds into `app.manifest.json`. An app that boots from that file reads lists instead of scanning, validates request arguments against schemas derived from your types, and needs no `typescript` at runtime.

## When to use

- You start a 4.x app, or move a 3.x app to the build step.
- You want request validation from TypeScript types, `spinajs doctor`, a typed client or `manifest:diff`: all of them read the manifest.
- The boot is slow or the production image should not carry `typescript`.

## What you need

- Packages: `@spinajs/cli` and `@spinajs/compiler` as dev dependencies. `@spinajs/manifest` comes with `@spinajs/configuration`.
- A `tsconfig.json` in the app's folder and a compile step (`npm run build`) that writes the app and its `config/` folder to the tsconfig `outDir`.

## Steps

1. Install the build tools.

```bash
npm i -D @spinajs/cli @spinajs/compiler
```

2. Compile the app. `spinajs build` reads the compiled config (`lib/config`), not `src/config`, to learn which folders the app scans.

```bash
npm run build
```

3. Build the manifest from the folder the app runs from, with the `APP_ENV` it runs under. Pass the same `--app`, `--apppath` and `--config-path` the app starts with, if it uses them.

```bash
APP_ENV=dev npx spinajs build
```

The command prints one line per diagnostic, then a summary. Shortened:

```text
warning CMP006 src/admin/ReportsController.ts:9 ReportsController (src/admin/ReportsController.ts) is not loaded from the manifest: no file under src/controllers (system.dirs.controllers) exports it, so a directory scan does not bring it in. It runs only if something registers it; otherwise move it there or declare its folder
services    41
controllers 6
routes      27
not loaded  1
models      8
schemas     54
diagnostics 0 error(s), 1 warning(s), 0 info
hash        47f7521612321fc90ebb904d6c0db1aaf014b826ecb98bfdf0121c9bc87f8d29
manifest written to /home/dev/shop/app.manifest.json
```

4. Read the diagnostics. `CMP006` means a class sits outside the dirs a directory scan would load, so the manifest lists it with `mountedBy: 'di'` and does not load it. Move the class into a scanned folder, or add its folder to `system.dirs.controllers` (see [Controller discovery](../../http/03-controller-discovery.md#configuration)), recompile and build again. The `not loaded` row counts these classes. Every code is listed in [Troubleshooting](../deploying.md#troubleshooting) and [Diagnostics](../../compiler/README.md#diagnostics).

5. Start the app with the manifest on. `prefer` uses the file when it exists and falls back to discovery when it does not.

```bash
SPINAJS_MANIFEST_MODE=prefer node lib/index.js
```

The boot log confirms it with the mode and the first 12 characters of the hash:

```text
Manifest app.manifest.json loaded ( prefer, 47f752161232 )
```

6. Rebuild the manifest after every change it records: a controller, route, argument type, DTO, model, migration, schedule, socket controller or CLI command, an installed or upgraded `@spinajs/*` package, or a change of `system.dirs`. A class the manifest does not list is not loaded.

## How it works

- `spinajs build` boots `Configuration` to read `system.dirs` for the current `APP_ENV`, then hands the dirs to `buildAppManifest` of `@spinajs/compiler`. The compiler never runs your code. It analyses the TypeScript program, merges the manifest fragments that each installed `@spinajs/*` package ships, and writes the file with a SHA-256 `hash` of its content.
- The command checks the written file against the manifest JSON Schema and removes it when it fails (`CLI002`). It exits with `1` on an analyzer error or `CMP007`, and with `--fail-on-warning` on any warning.
- At boot, `ManifestConfigurationSource` of `@spinajs/configuration` decides the mode once and calls `loadRuntimeManifest`. A file whose hash matches its content is used as it is; an edited or stale one is checked and refused.
- The controller, migration, schedule, socket controller, command and config file sources then read their lists from the manifest instead of scanning.

See [Runtime](../README.md#runtime), [Runtime modes](../README.md#runtime-modes) and [The app's own classes](../README.md#the-apps-own-classes).

## Variations

- **Another file name.** `spinajs build --out build/app.manifest.json`, then point the runtime at it with `SPINAJS_MANIFEST=build/app.manifest.json` or `system.manifest.path`.
- **Faster builds without schemas.** `spinajs build --no-schemas` skips schema derivation. Socket contracts then have no payload schemas, so a `require` boot of an app with contracts fails: use it only for quick local checks.
- **Check the wiring.** `npx spinajs doctor` reads the manifest and reports an injected token nothing registers, duplicate routes and unguarded routes ([spinajs doctor](../../compiler/doctor.md)).
- **No decorator metadata.** With a manifest in `prefer` or `require`, the app can compile with `"emitDecoratorMetadata": false`; the manifest records the types instead ([Building without decorator metadata](../README.md#building-without-decorator-metadata)).

## Pitfalls

- **Building before compiling.** The build reads `lib/config`. Without it no configured dir maps to the app, and the build stops with `CMP007` and writes nothing.
- **Building from another folder.** `system.dirs` is usually computed from the working directory. The build warns with `CLI001` when it is not the `tsconfig` folder, and the classes come out as `CMP006`.
- **Editing the manifest by hand.** The hash no longer matches. `prefer` logs a warning and falls back to discovery; `require` refuses to boot. Rebuild instead.
- **Committing the manifest.** It is a build product with the build machine's path in `app.root`. Build it in CI and in the image ([Ship a container image](04-ship-a-container-image.md)).

## See also

- [Run prefer in development and require in production](02-pick-a-mode-per-environment.md)
- [What is new in 4.x](../../whats-new-4.0.md#from-build-to-a-running-app)
- [`@spinajs/compiler`](../../compiler/README.md)
- [Command reference: build](../../cli/08-command-reference.md#build)
