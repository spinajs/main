# `@spinajs/templates-puppeteer`

The shared Puppeteer engine behind the PDF and image renderers. `PuppeteerRenderer` compiles a Pug template or takes raw HTML, loads it in a pooled headless Chromium with a local asset server, reports progress, and hands the page to a subclass that writes the file.

## Install

```sh
npm install @spinajs/templates-puppeteer
```

The sample below also needs `@spinajs/templates-pdf`. `puppeteer` downloads a Chromium build on install. Set `executablePath` in the renderer's config when the download is not possible.

## Features

| Feature | What it does |
| --- | --- |
| [Rendering to files](01-rendering-to-files.md) | Render a template or HTML string to a file; set asset URLs, timeouts and debug mode |
| [Render progress](02-render-progress.md) | Follow the phase and percent of a render; report progress from a script in the page |
| [Extending the renderer](03-custom-renderers.md) | Write a subclass for a new output, or change how a shipped renderer loads pages |
| [Browser pool](04-browser-pool.md) | Reuse one Chromium per renderer; write your own pool to render in a remote Chrome |
| [Local asset server](05-local-asset-server.md) | Load images, fonts and CSS from disk; write your own server to add more folders |
| [Untrusted content](06-untrusted-content.md) | See what a page may load and run; block chosen addresses; write a locked-down renderer for HTML from users |
| [Recipes](recipes/README.md) | Step-by-step guides: rendering in a Docker container, a cap on concurrent renders |

## Quick start

Render an HTML string to a PDF with the subclass from `@spinajs/templates-pdf`:

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { PdfRenderer } from '@spinajs/templates-pdf';

async function printReceipt(): Promise<void> {
  await DI.resolve(Configuration);
  const renderer = await DI.resolve(PdfRenderer, [{ format: 'A5', printBackground: true }]);

  try {
    await renderer.renderHtmlToFile('<h1>Receipt 2026/10/0042</h1><p>Total: 49.90 EUR</p>', 'out/receipt-0042.pdf');
  } finally {
    // closes the pooled Chromium so the process can exit
    await renderer.dispose();
  }
}

void printReceipt();
```

## Not in this package

It does not register a PDF or image renderer: install [`@spinajs/templates-pdf`](../templates-pdf/README.md) or [`@spinajs/templates-image`](../templates-image/README.md), or [write a subclass](03-custom-renderers.md). It does not render to a string: `render()` throws `NotSupported`.

## Exports

| Export | Kind | Page |
| --- | --- | --- |
| `PuppeteerRenderer` | abstract class | [Extending the renderer](03-custom-renderers.md) |
| `IPuppeteerRendererOptions` | interface | [Rendering to files](01-rendering-to-files.md#configuration) |
| `BrowserPool` | class | [Browser pool](04-browser-pool.md) |
| `LocalAssetServer` | class | [Local asset server](05-local-asset-server.md) |
| `RenderProgressReporter` | class | [Render progress](02-render-progress.md) |
| `parseProgressLine()`, `PAGE_PROGRESS_PREFIX` | function, constant | [Render progress](02-render-progress.md#page-progress-protocol) |

## Related packages

- [`@spinajs/templates`](../templates/README.md): `Templates`, the `TemplateRenderer` base class, `IRenderOptions` and the progress types.
- [`@spinajs/templates-pdf`](../templates-pdf/README.md): `PdfRenderer`, the `.pdf` subclass.
- [`@spinajs/templates-image`](../templates-image/README.md): `ImageRenderer`, the screenshot subclass.
- [`@spinajs/templates-pug`](../templates-pug/README.md): compiles the `.pug` source of `renderToFile()`; this package imports it.
- [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/README.md): renders PDFs in a queue worker and forwards progress to the job.
- [`@spinajs/di`](../di/README.md): `@PerInstanceCheck()`, `@LazyInject()` and list resolution used by the renderers.
