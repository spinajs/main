# @spinajs/asyncapi

For editing this package. Behaviour and API: [docs/asyncapi/README.md](../../docs/asyncapi/README.md). One pure
function in `src/build.ts`; `generate:asyncapi` in `packages/cli` is its only caller here. Applications commit the
output and diff it in CI, so a changed key or order shows up in their repositories.

## Test

From `packages/asyncapi`, one file or one test (without `--no-config` the whole suite runs):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/build.test.ts --grep "<name>" --bail`.

- The input is `packages/compiler/test/fixtures/app-basic/app.manifest.json`: a change there makes the snapshot here
  and the one of `packages/openapi` stale. A missing snapshot is written and passes: delete it, run the test and
  review the diff. `docs/asyncapi/01-generate-a-document.md` quotes parts of it.

## Invariants

- **Same manifest and options, same bytes.** Maps go through `sorted()`; the manifest order decides which of two
  schemas with one type name keeps the short component name. No clock, environment or file access.
- **`STREAM_FRAMES` repeats `WIRE_EVENTS`** of `@spinajs/http-socket-common`, a devDependency; a test compares them.
- **`segment()` writes `$2f;`, not `%2f`**, in workflow names: `@asyncapi/parser` decodes `%` in keys and then does
  not find them. Two different workflow and signal pairs must stay two channels.
- **`access: []` and `fields: ''` are not "nothing".** They are rules whose permission the build could not read. Test
  for `undefined`, never for an empty value, or a guarded command is shown as open.
- **`x-authz-permission` and `x-spina-fields` mean the same as in `packages/openapi`**: the handler's rule, else the
  controller's. Change both generators together.
