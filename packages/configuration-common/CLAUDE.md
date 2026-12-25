# @spinajs/configuration-common

The contracts and `format()`; everything that loads, merges or validates is in `packages/configuration`. For a change
to a contract, read [its CLAUDE.md](../configuration/CLAUDE.md) too. Behaviour:
[docs/configuration-common/README.md](../../docs/configuration-common/README.md).

Test one file, from `packages/configuration-common` (without `--no-config` the whole suite runs):
`npx ts-mocha -p tsconfig.json --no-config -n loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- **Imports:** only `@spinajs/di` and `luxon`. `@spinajs/internal-logger` depends on this package, so there is no
  logger here either.
- **Who imports it:** `@spinajs/configuration` re-exports all of it, so most packages import that one. Import this
  package where `@spinajs/configuration` would close a cycle or pull in Node code: loggers, protocols, renderer code.
- **Two entries.** A new file goes into `index.ts` and `index.browser.ts`. Code that imports a Node module goes into
  `variables-node.ts`, which the browser entry leaves out; elsewhere read the environment as
  `globalThis.process?.env`.
- **`Configuration` is implemented outside `packages/configuration` too** (`@spinajs/electron`, apps). Give a new
  member a default body, as `isBranched()` has; a new abstract member breaks them all.
- **`ConfigPaths` and `IConfigEntryOptions` are extended with `declare module '@spinajs/configuration-common'`**, also
  in files `spinajs generate:config-types` writes. Keep their names and export them from the package root.
- **`normalizeEnvironment()` picks config files and migrations.** Changing its result changes which migrations run.
- **`format()` runs on every log line.** It expands the placeholders of the layout in one pass and inserts values as they
  are. Never expand a value, `message` included: text from outside could then print `${env:NAME}`.
