# @spinajs/templates

For editing this package. Behaviour and API: [docs/templates/README.md](../../docs/templates/README.md). Every engine
package (`templates-*`, `template-mjml`) subclasses `TemplateRenderer`; `http`, `email-smtp-transport` and
`queue-templates-pdf` render through `Templates`. A mistake here serves a stale page or writes a reset token to the log.

## Test

From `packages/templates` (the tests build paths from the working directory):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/templates.test.ts --grep "<name>" --bail`.
Without `--no-config` the `spec` glob in `.mocharc.json` is added and the whole suite runs.

- The package has no engine of its own: tests use `StubRenderer` and `ThrowingRenderer` from the test file.
- The file boots one container. Change config with `Cfg.set()` through `setup(mode)`; it also turns
  `configuration.isDevelopment` off, which is on under mocha and makes an unset mode `always`.

## Invariants

- **`redacting()` stays inside `Perf.measure()`.** Moved outside, the span and the log sink get the raw error first.
  Every new render method of `Templates` needs both.
- **Bare paths never go through an fs provider.** `resolveContent()` and `changeToken()` read them with `fs/promises`;
  the default provider would resolve them against its `basePath`. `normalizeTemplate()` must leave `fs://` URIs
  unchanged: `path.normalize` breaks them on Windows.
- **`templates.cache.mode` has no default**, neither in `src/config` nor in `TEMPLATES_CONFIGURATION_SCHEMA`. A default
  turns off the `always` in development / `cache` in production fallback of `CacheMode`.
- **`withCache()` reads the change token before it compiles** and stores the entry only after a successful compile, so
  an edit during a compile is seen later and an error is never cached. Concurrent misses share one `Pending` compile.
- **The schema root stays open**: engine packages keep their own sections under `templates.*`.
- **The first registered renderer wins** an `Extension` or `Type`. The docs of all engines rely on this order.

## Where a change reaches further

- **A new argument or a new field of `IRenderOptions`**: TypeScript accepts an override with fewer parameters, so an
  engine that does not take the argument drops it silently. Check `CompiledTemplateRenderer` (takes no `options`),
  `MjmlRenderer` (must pass `options` to its inner `compile()`), `PuppeteerRenderer`, `Csv` and `XlsxRenderer`.
- **`getRendererFor()`** is how `PuppeteerRenderer.templateSourcePath()` tells a text engine from a file engine.
- **`resolveInputHtml()` and `cliProgressReporter()`** carry the `render-pdf` and `render-image` commands.
