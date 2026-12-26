# `@spinajs/templates-pdf`

Renders templates and raw HTML to PDF files through headless Chromium (Puppeteer). It adds `PdfRenderer`, a `TemplateRenderer` for the `.pdf` extension, the `templates.pdf` configuration and the `render-pdf` CLI command.

## Install

```sh
npm install @spinajs/templates-pdf
```

Puppeteer downloads Chromium on install. Where it cannot, point `templates.pdf.executablePath` at an installed Chrome; see [Renderer configuration](02-renderer-configuration.md).

Importing the package registers `PdfRenderer` in DI and, through `@spinajs/templates-puppeteer`, the Pug renderer.

## Features

| Feature | What it does |
| --- | --- |
| [Rendering PDFs](01-rendering-pdfs.md) | Print a template or an HTML string to a PDF file, with images, fonts and styles |
| [Renderer configuration](02-renderer-configuration.md) | Set Chromium launch options, asset server ports, timeouts and default PDF options |
| [Renderer instances and PDF options](03-renderer-instances-and-pdf-options.md) | Choose paper, margins, header and footer; each option set has its own browser |
| [Render progress](04-render-progress.md) | Show the phase and percent of a render; let the page report its own task counts |
| [`render-pdf` command](05-render-pdf-command.md) | Turn an HTML file or a template into a PDF from the command line or CI |
| [Extending the renderer](06-customizing-the-pdf-renderer.md) | Write a subclass to wait for fonts, stamp a watermark or fail on missing assets |
| [Writing a Puppeteer renderer](07-writing-a-puppeteer-renderer.md) | Write a renderer for another Chromium-made format on the same base class |
| [Recipes](recipes/README.md) | Step-by-step guides: an invoice with page numbers, fonts and images, PDF downloads |

## Quick start

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Templates } from '@spinajs/templates';
import '@spinajs/templates-pdf';

async function printInvoice() {
  await DI.resolve(Configuration);
  const templates = await DI.resolve(Templates);

  // compiles ./templates/invoice.pug, prints it to ./out/invoice-2026-117.pdf
  await templates.renderToFile('./templates/invoice.pdf', { number: 'FV/2026/117', total: 1230 }, './out/invoice-2026-117.pdf', 'en');

  // closes the pooled Chromium so the process can exit
  await DI.dispose();
}

void printInvoice();
```

## Not in this package

It does not render to a string: `PdfRenderer.render()` throws `NotSupported`. It does not compile templates itself: a registered text engine does, by default the Pug renderer of [`@spinajs/templates-pug`](../templates-pug/README.md). Rendering in a worker process lives in [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/README.md).

## Extension points at a glance

| Extension point | DI token and lifetime | Default | Page |
| --- | --- | --- | --- |
| The `.pdf` engine of `Templates` | `TemplateRenderer`, resolved as a list by `Templates`; `@PerInstanceCheck` | `PdfRenderer` | [Extending the renderer](06-customizing-the-pdf-renderer.md#replace-the-pdf-engine-of-templates) |
| The renderer resolved by class | `PdfRenderer` (registered as self), resolved with `[PDFOptions]` by the CLI and by `@spinajs/queue-templates-pdf` | `PdfRenderer` | [Extending the renderer](06-customizing-the-pdf-renderer.md#replace-pdfrenderer-for-code-that-resolves-it-by-class) |
| Render hooks | Protected methods of `PuppeteerRenderer`: `performRender()`, `configurePageTimeouts()`, `addPageEventListeners()`, `injectBaseHref()`, `armRenderWatchdog()`, `warnIfSlow()` | Implemented in `PuppeteerRenderer` / `PdfRenderer` | [Extending the renderer](06-customizing-the-pdf-renderer.md#hooks-you-can-override) |
| Renderer identity | `instanceOptions` getter and `__checkInstance__()` (`IInstanceCheck`) | `JSON.stringify(pdfOptions)` | [Renderer instances and PDF options](03-renderer-instances-and-pdf-options.md) |
| Sibling renderers | Abstract `PuppeteerRenderer` from `@spinajs/templates-puppeteer`, registered under `TemplateRenderer` | `PdfRenderer`, `ImageRenderer` (`@spinajs/templates-image`) | [Writing a Puppeteer renderer](07-writing-a-puppeteer-renderer.md) |
| Renderer options | Config key `templates.pdf` (`IPuppeteerRendererOptions`) | The package config file | [Renderer configuration](02-renderer-configuration.md) |
| Progress | `IRenderOptions.onProgress` callback and the page console protocol | none | [Render progress](04-render-progress.md) |
| CLI command | `RenderPdfCommand`, found through `system.dirs.cli` | `render-pdf` | [`render-pdf` command](05-render-pdf-command.md) |

## Related packages

- [`@spinajs/templates`](../templates/README.md): the `Templates` facade and the `TemplateRenderer` contract `PdfRenderer` implements.
- [`@spinajs/templates-puppeteer`](../templates-puppeteer/README.md): `PuppeteerRenderer`, the base class with the browser pool, asset server and progress reporter.
- [`@spinajs/templates-pug`](../templates-pug/README.md): compiles the `.pug` template before it is printed.
- [`@spinajs/templates-image`](../templates-image/README.md): the screenshot sibling of `PdfRenderer`, built on the same base.
- [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/README.md): renders PDFs in a worker process as a queue job.
- [`@spinajs/cli`](../cli/README.md): runs the `render-pdf` command.
- [`@spinajs/di`](../di/README.md): `@Injectable`, `@PerInstanceCheck` and `DI.unregister()` used to replace the renderer.
