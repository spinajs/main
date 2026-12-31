# @spinajs/eslint-plugin-orm

For editing this package. Behaviour and API: [docs/eslint-plugin-orm/README.md](../../docs/eslint-plugin-orm/README.md).

The rule edits code with `--fix`. A wrong row type compiles and is wrong at run time, so it writes only what the
analyzer has inferred and suggests the rest.

## Test

From `packages/eslint-plugin-orm`:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm --timeout 60000 test/<file>.test.ts --bail`.
Without `--no-config` the whole suite runs. The queries of the fixture are recorded by line and text in
`test/fixtures/app/app.manifest.json`: a new query needs a record there.

## Invariants

- **SQL knowledge lives in `@spinajs/compiler/sql`.** The rule finds templates, calls `analyzeSql()` and reports.
  `spinajs doctor` calls the same analyzer, so fix a wrong row there, not here.
- **Only errors of `REPORTED` codes become lint errors.** A doctor warning must not fail lint.
- **A manifest is never taken from another package:** the search ends at the first `package.json`.
- **A type argument the manifest does not know is not compared,** or `--fix` would undo what it has just written.
- **One stale report per file, and then nothing else:** a check against an old manifest gives false errors.
- **No type information.** The manifest carries what the rule must know.

## Where a change reaches further

- The root `eslint.config.mjs` turns the compiled rule on for a list of packages; rebuild before you judge it by lint.
- `docs.url` points to the `typed-sql` heading of `README.md`; the recipes link the same heading in the docs.
- A new code in `REPORTED` needs a row in `docs/eslint-plugin-orm/01-typed-sql.md` and a step in recipe 02.
