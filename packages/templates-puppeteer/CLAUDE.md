# @spinajs/templates-puppeteer

For editing this package. Behaviour and API:
[docs/templates-puppeteer/README.md](../../docs/templates-puppeteer/README.md).

The base class behind every PDF and image render. A wrong change here hangs renders, leaves Chromium processes behind
or prints a credential into the log.

## Test

From `packages/templates-puppeteer`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm -t 20000 test/<file>.test.ts -g "<name>" -b`.
Without `--no-config` the `spec` glob in `.mocharc.json` runs the whole suite.

- `progress.test.ts` and `asset-server.test.ts` start no browser; the others launch Chromium.
- No subclass ships here: after a change to `src/index.ts` run `test/templates.test.ts` of `templates-pdf` and
  `templates-image` too.

## Invariants

- **One browser per renderer, one page and one asset server per render.** `renderContentToFile` is the only place that
  opens and closes them. A render that fails or times out closes its page, never the browser: other renders use it.
- **Close failures never replace the result of a render.** `closePage` and `LocalAssetServer.close` log and swallow.
- **Nothing a page or Chromium wrote is logged as is.** Text goes through `loggableText`, errors through
  `loggableError`, URLs through `loggableEndpoint`; asset URLs carry presigned credentials. The error that is rethrown
  stays the original object. `test/render-error-log.test.ts` and `test/page-log.test.ts` check both.
- **`options.redact` must reach `TemplatingService.render()`.** `Templates` redacts only the call that gets the list: a
  template rendered without it puts the secret into the inner span, the error log lines and the `failed` progress
  message. Pass it on in every method that renders a template from the caller's options.
- **`instanceOptions` returns what `DI.resolve()` was given.** `__checkInstance__` compares the two as JSON; when they
  differ, each resolve builds a renderer with its own Chromium.
- **`LocalAssetServer` listens on `127.0.0.1` only**, and only on the directory it was given.
- **Progress never affects a render.** `RenderProgressReporter` does not await the callback and swallows its errors.

## Where a change reaches further

- `renderContentToFile`, `performRender`, `addPageEventListeners` and the `browserPool` and `assetServer` getters are
  overridden in applications. Keep their signatures, and run
  `node scripts/check-doc-samples.mjs templates-puppeteer templates-pdf templates-image queue-templates-pdf`.
- Phase order and percent bands in `src/progress.ts` reach the job rows of `queue-templates-pdf` and are described in
  `docs/templates-puppeteer/02`, `docs/templates-pdf/04` and `docs/queue-templates-pdf/04`.
- `PAGE_PROGRESS_PREFIX` is written by scripts inside application templates. Do not rename it.
