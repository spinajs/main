# @spinajs/ai-tools

For editing this package. Behaviour and API: [docs/ai-tools/README.md](../../docs/ai-tools/README.md). The package is
public and MIT; other packages and a commercial runtime are written against its root exports.

## Test

From `packages/ai-tools`, one file or one test; none needs a live service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

## Invariants

- **Declarations only.** No service, no endpoint, no configuration, and nothing that acts on a declaration. Checks
  and defaults applied to one belong to whoever reads it.
- **The entry depends on `@spinajs/di` and `@spinajs/exceptions` only** and imports nothing from
  `@spinajs-commercial/`.
- **`assertToolName` tests the private `NAME`, not the exported `TOOL_NAME`.** `compile()` changes the expression of
  a frozen `RegExp` too. No test calls `TOOL_NAME.compile()`: the test files of one run share the object.
- **`AI_TOOL_DEFAULTS` is the only copy of a default.** A new optional option that has a default gets its value
  there and nowhere else.

## Where a change reaches further

- **`src/index.ts`** is the contract; `test/exports.test.ts` pins its run-time names. A new optional option is a
  minor change. Renaming or removing an export, or changing the type of an option, breaks every reader.
- **The messages of `assertToolName`** are matched by tests of the units that call it (`is not a tool name`,
  `the limit is`, `reserved group '<group>'`).
