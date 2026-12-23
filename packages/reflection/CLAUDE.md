# @spinajs/reflection

For editing this package. Behaviour and API: [docs/reflection/README.md](../../docs/reflection/README.md). Read
[07-listing-from-a-manifest](../../docs/reflection/07-listing-from-a-manifest.md) before changing a scan.

Controllers, models, migrations, commands and schedules of an application are found through this package. A class it
misses is not an error anywhere: the route or the job is just not there.

## Test

From `packages/reflection`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. Suite: `npm test`.

## Invariants

- **Importing the root does not load `glob` or `typescript`.** `loadGlob` imports `glob` on the first scan, and the
  TypeScript helpers live in the `/typescript` subpath. `test/lazy-imports.test.ts` checks it.
- **No import of `@spinajs/log`**: it closes a reference cycle. Log through `InternalLoggerProxy`.
- **A scan and a manifest list the same classes in the same order.** `inScanOrder` sorts as the scan does, with
  `localeCompare(…, 'en')`; the order decides which class wins a duplicate name.
- **A listing with a `typeMatcher` always scans.** The matcher needs the file, which a manifest entry does not have.
- **The result is shared by the whole process.** The cache key is the scan settings and the manifest object, not the
  `Configuration`. A new scan option must be part of the key, and a consumer copies a `ClassInfo` before changing it
  (`FilesystemControllerSource` in `packages/http`).
- **A missing directory is not an error**: a warning for the application's own folder, a quieter line for one in
  `node_modules` (`isInstalledPackageDir`).

## Where a change reaches further

- **A new key in `MANIFEST_SECTIONS`** needs a `ManifestSection` in `packages/manifest/src/types.ts` and a compiler
  that writes that section; without it a manifest build finds nothing.
- **ORM migrations do not use `@ListFromFiles`.** Their sources call `listFromManifest` directly, so its signature is
  shared with `packages/orm`.
- **Schedules rely on the import itself**: loading the file fills `ScheduleRegistry`. A change that lists classes
  without importing their files stops schedules, with no failing test here.
