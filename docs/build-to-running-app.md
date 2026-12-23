# From build to a running app

`spinajs build` writes a manifest, `app.manifest.json`: a list of the routes, schemas and classes of your app. This page takes a TypeScript app to a process that boots from that list: the four steps, which manifest mode to pick, when to build again, and the checks for CI.

An app that `npm create spinajs` writes has these steps in its npm scripts; see [Getting started](getting-started.md#deploy). Read on to add them to an app of your own.

## Requirements

- Node.js 22 or later.
- `"type": "module"` in `package.json`, and `.js` at the end of relative imports.
- `module` and `moduleResolution` set to `nodenext` or `node16` in `tsconfig.json`.
- `@spinajs/cli` and `@spinajs/compiler` as dev dependencies, next to the packages the app uses.
- `system.dirs` in the config of the app, with the compiled folders of your classes, such as `lib/controllers`. Without it the build stops with [`CMP007`](compiler/diagnostics/CMP007.md), which shows an example.

> [!NOTE]
> `@spinajs/compiler` and `create-spinajs` are first published with SpinaJS 4.0.0. Until that release is on npm, installing them ends with a 404 error.

## Steps

1. Turn the manifest on. Set `prefer` in a config file, for development:

   ```ts title="src/config/system.ts"
   export default {
     system: {
       manifest: { mode: 'prefer' },
     },
   };
   ```

   If this file already sets `system.dirs`, add `manifest` next to it.

2. Compile the app with your own TypeScript build. `spinajs build` and the app read the compiled config files, so compile again after each change of the config.

   ```sh
   npm run build
   ```

3. Build the manifest, in the folder the app runs from and with the `APP_ENV` it runs with. If the app starts with `--app`, `--apppath` or `--config-path`, pass the same values.

   ```sh
   APP_ENV=production npx spinajs build --fail-on-warning
   ```

   Read what it prints. `CMP006` names a class that no scanned folder loads: the manifest lists it, but the app does not load it from there. See [The app's own classes](manifest/05-the-apps-own-classes.md).

4. Run the app in `require` mode. Ship `app.manifest.json` with `lib/`.

   ```sh
   APP_ENV=production SPINAJS_MANIFEST_MODE=require node lib/index.js
   ```

### Where to set the mode and the file

The environment variable wins over the config file. Set `require` only where the app starts, not in the config file and not for the build: `spinajs build` loads the same configuration, and in `require` mode it stops with `ManifestMissing` as long as there is no manifest.

The app looks for `app.manifest.json` in the working directory; `system.manifest.path` or `SPINAJS_MANIFEST` names another file. If you start the app from another folder than its own, set `SPINAJS_MANIFEST_ROOT` to the app's folder.

For a container image, probes and shutdown, go on to [Deploying a manifest-built app](manifest/deploying.md). For an app without `node_modules`, see [One-file bundle](manifest/deploying.md#one-file-bundle).

## `off`, `prefer` or `require`

| | `off` | `prefer` | `require` |
| --- | --- | --- | --- |
| Reads the manifest | never | when the file exists; an edited one is ignored with a warning | always; a missing or edited one stops the boot |
| Controllers, migrations, schedules, socket controllers, commands | folder scans | from the manifest only; folder scans when no manifest is in use | from the manifest only |
| Checks request arguments against their types | no | yes | yes |
| Turns query, path and header values into the declared types | no | yes | yes |
| A derived schema that does not compile | not used | the argument is not checked, and an error is logged | stops the boot |
| Socket contracts | not enforced | enforced; what cannot be checked is skipped with a warning | enforced; what cannot be checked stops the boot |
| Build without decorator metadata | arguments have no type; errors in the log | works; errors in the log for a type the manifest lacks | works; a type the manifest lacks stops the boot |
| Needs `typescript` at run time | yes, unless the controller cache is built before | not for controllers in the manifest | no |

The two rows on arguments apply to `prefer` only while a manifest is in use. A controller that your code registers itself, with `DI.register()` for example, does not come from these lists; in `require` the manifest must still describe it.

- **`off`** is the framework default. Use it while you add the build step, or for an app that must scan.
- **`prefer`** is for development. Without a manifest the app scans its folders and starts, but it checks nothing against your types. Do not rely on it for security.
- **`require`** is for production and CI. The app never starts without the manifest, so validation and socket contracts are always on.

Before you switch `prefer` or `require` on in an existing app, read [What changes when you switch manifest mode on](manifest/04-runtime-modes.md#what-changes-when-you-switch-manifest-mode-on).

## When to build again

The manifest is a snapshot of the code. Build again after you:

- add, remove or change a controller, route, argument type, DTO, model, migration, schedule, socket controller or command;
- install or upgrade an `@spinajs/*` package;
- change `system.dirs`, or build for another `APP_ENV`.

If you renamed or removed a CLI command, run that build with the manifest off:

```sh
SPINAJS_MANIFEST_MODE=off npx spinajs build
```

In `prefer` the CLI takes its list of commands from the old manifest. It does not find the class there any more and stops with `does not export class` before the build starts.

> [!WARNING]
> No mode compares the manifest with your source code. The hash check finds a manifest that somebody edited, not one that is older than the code. A new controller in a scanned folder is then not loaded, and a changed DTO is checked against its old schema, without an error.

Some differences between the manifest and the app do show at boot:

| What differs | `prefer` | `require` |
| --- | --- | --- |
| A listed class is no longer exported by its file | `ManifestMissing` | `ManifestMissing` |
| A dependency of the app is listed but not installed | its classes are skipped | `ManifestMissing` |
| Your code registers a controller the manifest does not list | starts; reads the parameter names with `typescript` | `NoControllerMetadata` |
| A command or event of a socket contract has no handler any more | warning | stops the boot |

To be sure, build the manifest in the same job as the code you ship. Then [compare the hash](manifest/deploying.md#check-what-runs) of the running app with the one the build printed.

## CI

These steps build the app, check the wiring and fail when a committed client is out of date:

```yaml
- run: npm ci
- run: npm run build
- run: npx spinajs build --fail-on-warning
  env:
    APP_ENV: production # where this manifest runs
- run: npx spinajs doctor --format github
- run: npx spinajs generate:client --out src/generated/client.ts --check
- run: npx tsc --noEmit
```

- A manifest belongs to the `APP_ENV` it was built with. If you ship the one from this job, build it with the `APP_ENV` of the deployment, as above.
- `spinajs build` exits with 1 on an error, and with `--fail-on-warning` also on a warning of the app.
- `spinajs doctor` exits with 1 on an error. Add `--fail-on warning` to fail on warnings of the app too.
- `generate:client --check` writes nothing. It exits with 1 and lists the files that differ. Leave the step out if you do not commit a client.
- Do not commit the manifest. Build it in CI.

[Manifest diff and CI](manifest/diff-and-ci.md) adds a report of breaking API changes to each pull request.

## Related

- [Production checklist](manifest/production-checklist.md): ten checks before the first deploy.
- [Runtime modes](manifest/04-runtime-modes.md): where the mode is read, and what each one changes.
- [Command reference](cli/08-command-reference.md#build): every option of `spinajs build`.
- [Ship to production](recipes/11-ship-to-production.md): configuration, secrets, migrations and an image, step by step.
