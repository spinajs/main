# Run prefer in development and require in production

A developer's machine should keep working when the manifest is missing, and production should refuse to start without one. Set `system.manifest.mode` in the app's own config files, one value for every environment and a stricter one for production, and override it per process with the environment.

## When to use

- Development boots should fall back to directory scans while nobody has run `spinajs build` yet.
- Production must boot from the manifest, and fail at boot when the file is missing or was edited after the build.
- You need to switch the manifest off for one run to debug, without changing files.

## What you need

- Packages: `@spinajs/configuration`, plus `@spinajs/cli` and `@spinajs/compiler` to build the manifest
- A manifest build, see [Build a manifest and boot from it](01-build-and-boot-from-a-manifest.md)
- The environment names of your config files: `normalizeEnvironment()` turns `development` into `dev` and `production` into `prod` ([Environments](../../configuration/02-environments.md))

## Steps

1. Put the mode every environment uses in a shared config file of the app, `src/config/system.ts`:

```ts sample
export default {
  system: {
    manifest: { mode: 'prefer' },
  },
};
```

2. Add the production file `src/config/system.prod.ts`. It is loaded after the shared one when `APP_ENV` is `prod` or `production`, and only the keys it sets change:

```ts sample
export default {
  system: {
    manifest: { mode: 'require' },
  },
};
```

3. Compile, so the files exist as `lib/config/system.js` and `lib/config/system.prod.js`. The mode is read from the compiled `.js` and `.json` files of the app's config dirs, never from `.ts`.

4. Build the manifest under the environment that will run it. The build records the value as `buildEnv`; a boot under another `APP_ENV` logs one warning in `prefer` and `require`. Switch the mode off for this one command: `spinajs build` loads the same configuration, and with `require` from `system.prod.js` it stops with `ManifestMissing` while there is no manifest yet.

```bash
npm run build
APP_ENV=production SPINAJS_MANIFEST_MODE=off npx spinajs build --fail-on-warning
APP_ENV=production node lib/index.js
```

5. Override the files for one process when you need to. The environment wins over the config files:

```bash
SPINAJS_MANIFEST_MODE=off node lib/index.js                      # scan as without a manifest
SPINAJS_MANIFEST=/srv/shop/app.manifest.json node lib/index.js   # a manifest in another place
```

6. Before you turn `prefer` or `require` on for an existing app, go through [What changes when you switch manifest mode on](../04-runtime-modes.md#what-changes-when-you-switch-manifest-mode-on). Request arguments are validated against schemas derived from their types, query, path and header values arrive coerced (`?exact=true` becomes the boolean `true`), and undeclared root keys of a whole body are dropped from the DTO. Run the app's HTTP tests in the new mode first.

## How it works

`ManifestConfigurationSource` runs first among the configuration sources (Order 0) and decides `system.manifest` once per configuration load:

1. `SPINAJS_MANIFEST_MODE` and `SPINAJS_MANIFEST` from the environment win.
2. Then `system.manifest` from the app's own config dirs (`src/config`, `lib/config`, `dist/config`, `build/config`, `config`, the app and custom dirs): the shared files, then the files of the current `APP_ENV`.
3. Then the defaults: `mode: 'off'`, `path: 'app.manifest.json'`.

It registers the result, loads the manifest with `loadRuntimeManifest`, and sets the final configuration's `system.manifest` to that value whatever a later source merges there.

| Mode | Missing file | File edited after the build | Validation from types |
| --- | --- | --- | --- |
| `off` | not read | not read | no |
| `prefer` | discovery | warning, then discovery | yes; what cannot be verified is skipped with a warning |
| `require` | `ManifestMissing` | the boot fails | yes; the boot fails on what cannot be verified |

The boot compares the file with the hash inside it, not with your code. See [When to build again](../../build-to-running-app.md#when-to-build-again).

See [One switch](../04-runtime-modes.md#one-switch) and [`off`, `prefer` or `require`](../../build-to-running-app.md#off-prefer-or-require).

## Variations

- **Mode from the environment only.** Leave the config files out and set `SPINAJS_MANIFEST_MODE=require` in the image or the process manager, as [Ship a container image](04-ship-a-container-image.md) does.
- **Schema check at every boot.** A manifest whose hash matches is not checked against the JSON Schema again, because `spinajs build` checked it. `SPINAJS_MANIFEST_VALIDATE=1` checks it at every boot.
- **Tests.** `withManifest(manifest, 'require')` of `@spinajs/testing` registers a manifest and a mode for one test app; that decision wins over the environment and the config files ([createTestApp](../../testing/01-create-test-app.md)).

## Pitfalls

- **`system.manifest` in the wrong place.** Only the environment and the app's own config files switch the mode. The same key in a package's config, a remote source or an `onLoad` hook is replaced by the decided value.
- **A misspelled key.** Only `path` and `mode` exist. Another key under `system.manifest` is logged as `Unknown system.manifest keys ... are ignored` and dropped.
- **A misspelled mode.** A mode other than `off`, `prefer` or `require` fails the boot with a message naming the three.
- **Treating `prefer` as a guarantee.** It does not enforce what it could not verify, and it falls back to scans when the file is gone. Use `require` wherever validation or socket contracts are a security boundary.
- **Building with the mode on.** `spinajs build` boots in the mode of the app and reads the old manifest first. In `require` it stops when the file is missing or edited, although the message tells you to run `spinajs build`. In `prefer` and `require` it stops with `<file> does not export class <Class>` after you rename or remove a CLI command class, because the CLI lists its commands from the old manifest. `SPINAJS_MANIFEST_MODE=off` on the `spinajs build` line avoids all of these, also in a Dockerfile or a CI job.
- **A manifest older than the code.** Neither `prefer` nor `require` compares it with your source: a new controller in a scanned folder is not loaded, and a changed DTO is checked against its old schema. The boot stops when a listed class is gone and, in `require`, when you register a controller yourself that the manifest does not list. Rebuild after code changes.

## See also

- [Build a manifest and boot from it](01-build-and-boot-from-a-manifest.md)
- [Runtime modes](../04-runtime-modes.md)
- [Use different values per environment](../../configuration/recipes/02-values-per-environment.md)
- [Validation from the manifest](../../http/04-route-arguments.md#validation-from-the-manifest)
