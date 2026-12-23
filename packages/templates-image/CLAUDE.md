# @spinajs/templates-image

For editing this package. Behaviour and API:
[docs/templates-image/README.md](../../docs/templates-image/README.md).
The render itself is in `templates-puppeteer`; read [its guide](../templates-puppeteer/CLAUDE.md) first.

## Test

From `packages/templates-image` (the tests build paths from the working directory), one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm -t 20000 test/<file>.test.ts -g "<name>" -b`.
Without `--no-config` the whole suite runs. Every file launches Chromium.

## Invariants

- **`screenshotOptions` can be `undefined`.** `Templates` resolves the renderer without options, so `Extension` falls
  back to `.png`.
- **`Extension` follows `screenshotOptions.type`.** A JPEG or WebP renderer therefore does not serve `.png` templates.
- **The `render-image` command disposes its renderer in `finally`.** Otherwise Chromium keeps the CLI process alive.

## Where a change reaches further

- Applications register subclasses `.as(ImageRenderer)`, and the `render-image` command resolves that token with
  `[{ type }]`.
