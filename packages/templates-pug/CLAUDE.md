# @spinajs/templates-pug

For editing this package. Behaviour and API: [docs/templates-pug/README.md](../../docs/templates-pug/README.md).
`@spinajs/http` imports it, and the PDF and image engines render their pages with it.

## Test

From `packages/templates-pug` (the tests build paths from the working directory):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/templates.test.ts --grep "<name>" --bail`.

## Invariants

- **Compile from a path, not from a string.** `compile()` calls `resolveLocalPath()` and `compileFile()`; pug resolves
  `include` and `extends` from that path. `resolveContent()` breaks every template with a layout.
- **`pug` is loaded on the first compile** (`loadPug`). Import only types from `pug` at the top of `src/index.ts`:
  every HTTP application loads this module, also without pug templates.
- **`buildContext()` merges into a new object.** Callers reuse the model; a test checks that it is not changed.
- **The language goes into the context, never into the compiled function.** One compiled template serves all languages.

## Where a change reaches further

- `Type` `pug` and `Extension` `.pug` are fixed names: `PuppeteerRenderer` compiles `<name>.pug` for `<name>.pdf`.
