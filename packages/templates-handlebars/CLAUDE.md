# @spinajs/templates-handlebars

For editing this package. Behaviour and API:
[docs/templates-handlebars/README.md](../../docs/templates-handlebars/README.md). Mail templates of applications use it
directly and through `@spinajs/templates-mjml`.

## Test

From `packages/templates-handlebars` (the tests build paths from the working directory):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/templates.test.ts --grep "<name>" --bail`.

## Invariants

- **Every function exported from `src/helpers/index.ts` becomes a global helper.** Keep a function that is not a helper
  in a file that `index.ts` does not export, as `src/helpers/options.ts`.
- **A helper with an optional last parameter calls `isHbOptions()` on it.** Handlebars passes its `options` object as
  the last argument, so the parameter is never `undefined`.
- **A new helper replaces an application's helper of the same name**: `resolve()` registers the built-ins after the
  application's imports ran. Treat a new name as a change for users.
- **`precompile()` runs before `compile()`.** `Handlebars.compile()` parses on the first render only, so without it a
  broken template is cached.
- **A helper returns text and lets `{{ }}` escape it.** Return a `SafeString` only for text the helper escaped, as
  `escapeHtml`.

## Where a change reaches further

- `MjmlRenderer` finds this engine by `Type` `handlebars` and passes `.mjml` files: do not check the file extension.
- Adding or removing a helper changes the tables and the number of helpers in `docs/templates-handlebars` (`README.md`,
  `01`, `02` and `03`).
