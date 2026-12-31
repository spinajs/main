# @spinajs/testing

For editing this package. Behaviour and API: [docs/testing/README.md](../../docs/testing/README.md).

The suites of about 50 packages boot through it and load its `lib/`. A leak or a wrong restore here shows up as a
failure in another package's test, in another file.

## Test

From `packages/testing`:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. The log prints after the results: look for `passing` above it.

## Invariants

- **No dependency on `http`,** which uses this package in its tests. `src/contract.ts` holds copies of the `Contract*`
  types and the two keys of `packages/http/src/contract.ts`, and of `DECIMAL_PATTERN` in
  `packages/validation/src/formats.ts`. Change both sides together.
- **One root app at a time.** `rootClaim` is taken before the first `await` of a boot and released when the restore has
  ended, on every path. A path that keeps it blocks every later suite in the process.
- **After every `await` in `boot()` call `alive()`.** An abandoned boot must not touch root, which another app may hold.
- **Dispose before the restore, loggers last.** Services still read their configuration while they stop. Only the last
  open app calls `Log.clearLoggers()`: another live app holds those loggers.
- **A child app cleans root too:** `dropRootSingletonsSince` removes what static `DI.resolve()` cached there, and
  `withManifest` counts its holds, as two apps may share one manifest object.
- **`dispose()` is idempotent** and rejects on a contract violation only after the container is restored.
- **`configurationOf` copies its values** for each boot, so a test that changes the configuration does not change the
  object it passed.

## Where a change reaches further

- `docs/testing/01-create-test-app.md` lists each option, and what `dispose()` does not undo.
- `packages/testing-orm` builds on `createTestApp`, and so do the tests in `packages/create-spinajs/templates`.
