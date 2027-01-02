# @spinajs/openapi

For editing this package. Behaviour and API: [docs/openapi/README.md](../../docs/openapi/README.md). `packages/cli`
(`generate:openapi`) and `packages/http-swagger` call `manifestToOpenApi`. Applications commit the output and generate
clients from it, so a renamed component or `operationId` breaks them.

## Test

From `packages/openapi`, one file or one test (without `--no-config` the whole suite runs):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- The input is `packages/compiler/test/fixtures/app-basic/app.manifest.json`: a change there makes the snapshot here
  and the one of `packages/asyncapi` stale. A missing snapshot is written and passes, except in CI: delete it, run the
  test and review the diff. `docs/openapi/01-generate-a-document.md` quotes parts of it.
- A test that adds a new shape to the document also lints it with Redocly (`lints clean` tests).

## Invariants

- **Same manifest and options, same bytes.** Sort by code unit (`a < b`), not `localeCompare`. No clock or file
  access.
- **`@spinajs/http` is a devDependency only.** `cache-headers.ts`, `idempotency.ts`, `list-headers.ts` and `problem.ts` repeat its
  names, texts and schema; the test of the same name, or `test/build.test.ts` for `problem.ts`, compares them.
- **An `@ExportRequest()` or `@Paged()` route reads the same here and in the builder of `@spinajs/http-swagger`**, apart
  from the JSON body, the text of the 400 and what the build cannot read:
  `packages/http-swagger/test/swagger-paged-list.test.ts` compares both documents of one controller.
- **Steps of `buildResponses` never replace a status an earlier step gave.** The order decides whose description wins:
  `idempotent` and `exporting` come before the implied 400 of the arguments.
- **The registry reserves a component name before it rewrites the schema** (`ref`, `hoistDefs`), or a recursive type
  never ends. A `$ref` that resolves to nothing throws; do not drop it.
- **A key under `properties` or `patternProperties` is a user's name; `enum`, `const`, `default` and examples hold
  data** (`NAME_MAPS`, `OPAQUE`): neither is read as a keyword. `refs.ts` has its own copy of both sets.
- **`access: []` is a rule the build could not read, not "no rule".** Compare `ruleOf()` with `undefined`; the
  operation must stay guarded.
- **The `x-authz-*` extensions equal those `@spinajs/authz-http` writes** at run time (`swaggerAccess`).
