# @spinajs/templates-mjml

For editing this package. Behaviour and API: [docs/template-mjml/README.md](../../docs/template-mjml/README.md). The
folder is `template-mjml`, the npm name `@spinajs/templates-mjml`. `@spinajs/email` imports it, so each application that
sends mail loads it.

## Test

From `packages/template-mjml` (the tests build paths from the working directory):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/mjml.test.ts --grep "<name>" --bail`.

## Invariants

- **Pass `options` to `Templates.compile()`.** The Handlebars pass has its own perf span; without `options.redact` that
  span logs an error with the secret in it, although the outer span is redacted.
- **Keep `import '@spinajs/templates-handlebars'`.** Nothing uses a name from it; the import registers the engine that
  `render()` looks up by `Type`.
- **Do not cache the final HTML** with `withCache()`: its key is the template path, and the HTML holds model data.
- **`filePath` is set for local templates only** (`mjmlOptions()`), and a configured `templates.mjml.filePath` wins.
  MJML resolves `mj-include` from it.
- **The timer name has a counter and `timeEnd()` runs in `finally`.** Renders of one template overlap.
