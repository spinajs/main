# Ship a container image that boots from the manifest

Build the manifest in the image build, right after the compile, and start the container in `require` mode. The image then carries no compiler and no `typescript`, the boot skips the directory scans, and a container without its manifest, or with an edited one, stops at start. Building both in one stage keeps the manifest and the code in step: the boot does not compare them.

## When to use

- You deploy a SpinaJS app as a container image, or to any machine other than the one that built it.
- Production should fail fast on a missing or edited manifest.
- You want to prove which build a running instance serves.

## What you need

- Packages: `@spinajs/cli` and `@spinajs/compiler` as dev dependencies; `@spinajs/telemetry` to read the running hash over HTTP
- An app that builds and boots from a manifest ([Build a manifest and boot from it](01-build-and-boot-from-a-manifest.md))

## Steps

1. Write the Dockerfile. The order matters: compile, then build the manifest in the same working directory and under the same `APP_ENV` the app runs with, then copy `lib/` and the manifest into a runtime stage that installs only production dependencies.

```dockerfile
FROM node:22 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV APP_ENV=production
RUN npx spinajs build --fail-on-warning

FROM node:22-slim
WORKDIR /app
ENV APP_ENV=production SPINAJS_MANIFEST_MODE=require
COPY --from=build /app/package.json /app/package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/lib ./lib
COPY --from=build /app/app.manifest.json ./
CMD ["node", "lib/index.js"]
```

`lib/index.js` and the layout are your app's. If the app starts with `--app`, `--apppath` or `--config-path`, pass the same options to `spinajs build`.

2. Optionally check the wiring in the build stage. `spinajs doctor` exits with `1` on an error, so a broken registration stops the image build:

```dockerfile
RUN npx spinajs doctor
```

3. Run the image. The boot log names the manifest, the mode and the first 12 characters of its hash:

```text
Manifest app.manifest.json loaded ( require, 47f752161232 )
```

4. Check what runs. The `hash` row of `spinajs build` in the image build is the manifest the image carries. With `@spinajs/telemetry` installed, the health probe reports the hash of the manifest the app booted from:

```bash
curl -s https://shop.example.com/telemetry/health | jq -r .manifest.hash
```

The two must be equal. `null` means the app booted without a manifest: `off`, or `prefer` with a missing or edited file. `require` never does that.

## How it works

- `spinajs build` records `app.root`, the folder it ran in. At boot `appRootOf` uses `SPINAJS_MANIFEST_ROOT` when set, else `app.root` when that folder exists on this machine, else the working directory. Building and running in `/app` keeps the paths the same.
- Every file the manifest names (controllers, migrations, package config files) is resolved through `manifestFileFor`, which refuses a file that leaves the root of its package. Packages are found under `node_modules`, as Node resolves them.
- In `require` the boot skips the `node_modules/@spinajs/*` config walk, the directory scans, the `.d.ts` parsing of the controller cache and the `typescript` load. `glob` loads only in a few cases, so keep it installed: the packages depend on it.
- The hash leaves out `app.root`, `generatedAt` and `compilerVersion`, so the same code built in another folder or at another time gives the same hash. It covers `buildEnv` and what the build read from `system.dirs`.

See [Deploying a manifest-built app](../deploying.md) and [Environment variables](../deploying.md#environment-variables).

## Variations

- **Build and run in different folders.** When the build stage runs in `/build` and the runtime in `/srv/shop`, set `SPINAJS_MANIFEST_ROOT=/srv/shop`. The same holds for release folders swapped by a symlink: a manifest carried to the next release keeps pointing at the old folder while that folder exists.
- **The manifest somewhere else.** `SPINAJS_MANIFEST=/etc/shop/app.manifest.json` names the file; a relative path resolves against the working directory.
- **Schema check at every boot.** `SPINAJS_MANIFEST_VALIDATE=1` checks the manifest against its JSON Schema even when the hash matches.
- **Report the hash without telemetry.** `bootedManifestOf` of `@spinajs/configuration` returns `{ mode, hash }` and never throws. Call it after `Configuration` resolved, for a log line or your own status route:

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, bootedManifestOf } from '@spinajs/configuration';

async function logBootedManifest(): Promise<void> {
  await DI.resolve(Configuration);
  const { mode, hash } = bootedManifestOf(DI.RootContainer);
  console.log(`manifest mode ${mode}, hash ${hash ?? 'none'}`);
}

void logBootedManifest();
```

- **No `node_modules` at all.** Bundle the app into one file instead ([Bundle the app into one file](05-bundle-the-app-into-one-file.md)).

## Pitfalls

- **The manifest from another build.** A manifest built before the last compile lists a class the deployed file no longer exports, and the boot fails with `ManifestMissing: <file> does not export class <Class> ...`. Build the manifest in the same stage, after the compile.
- **The manifest not copied.** `require` without the file fails with `ManifestMissing: system.manifest.mode is 'require' but <file> does not exist`.
- **Another `APP_ENV` at run time.** The boot logs `Manifest was built under APP_ENV '<a>', running under '<b>'`. Build under the environment the container runs, or accept the warning when you promote a staging image whose dirs are the same.
- **`off` in an image without `typescript`.** The controller cache needs `typescript` to read parameter names, and the boot fails with `NoControllerMetadata`. Keep the manifest on, or prebuild the cache with `spinajs http:controllers:cache`.

## See also

- [Deploying a manifest-built app](../deploying.md)
- [Check what runs](../deploying.md#check-what-runs)
- [Health and readiness](../../telemetry/08-health-and-readiness.md#the-manifest-the-app-booted-from)
- [Fail a pull request on a breaking API change](03-fail-a-pull-request-on-breaking-api-changes.md)
