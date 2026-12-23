# @spinajs/templates-pdf

For editing this package. Behaviour and API:
[docs/templates-pdf/README.md](../../docs/templates-pdf/README.md).
The render itself is in `templates-puppeteer`; read [its guide](../templates-puppeteer/CLAUDE.md) first.

## Test

From `packages/templates-pdf` (the tests build paths from the working directory), one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm -t 20000 test/<file>.test.ts -g "<name>" -b`.
Without `--no-config` the whole suite runs. Every file launches Chromium.

- `visual.test.ts` compares with `test/visual/golden.png`. A new Chromium can fail it without a regression: look at
  `diff.png`, then run it with `UPDATE_GOLDEN=1`. A missing golden is created and passes.

## Invariants

- **`path` is the last key of `page.pdf()`** in `performRender`. The caller's output path wins over
  `templates.pdf.options` and over the instance's `PDFOptions`.
- **`pdfOptions` can be `undefined`.** `Templates` resolves the renderer without options.
- **The `render-pdf` command disposes its renderer in `finally`.** Otherwise Chromium keeps the CLI process alive.

## Where a change reaches further

- `queue-templates-pdf` resolves `PdfRenderer` by its class with the job's `pdfOptions`, and applications register
  subclasses `.as(PdfRenderer)`. A new constructor argument reaches neither.
- `Type` (`pdf`) and `Extension` (`.pdf`) are how `Templates` finds the renderer.
