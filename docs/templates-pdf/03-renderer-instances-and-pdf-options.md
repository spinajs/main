# Renderer instances and PDF options

A `PdfRenderer` instance carries one set of Puppeteer `PDFOptions` (paper, margins, header, footer) and owns one pooled Chromium. Resolve it with options to choose the page layout. Every resolve with equal options returns the same instance, and `DI.dispose()` closes them all.

## How it works

1. `DI.resolve(PdfRenderer, [pdfOptions])` passes `pdfOptions` to the constructor. The renderer is an `AsyncService`, so `resolve()` returns a `Promise`.
2. `PdfRenderer` is `@PerInstanceCheck()`: DI asks each cached instance `__checkInstance__(options)`. `PuppeteerRenderer` compares `JSON.stringify()` of its own `pdfOptions` with that of the options passed.
3. A match returns the cached instance. No match builds a new instance and caches it too, so there is one instance per distinct option set.
4. The first render of an instance launches its Chromium; later renders open a page in it. A crashed or disconnected browser is relaunched by the next render ([Browser pool](../templates-puppeteer/04-browser-pool.md)).
5. `DI.dispose()` calls `dispose()` on every cached instance. It closes the pages, then the browser, with `SIGKILL` as the fallback.

| Call | Returns |
| --- | --- |
| `DI.resolve(PdfRenderer, [pdfOptions])` | The instance of that option set, built on the first call |
| `DI.resolve(PdfRenderer)` | The instance without options. `Templates` uses the same one |

## Configuration

Defaults for every instance go into [`templates.pdf.options`](02-renderer-configuration.md#configuration); the options an instance is resolved with win key by key. Common `PDFOptions` fields (all optional, from Puppeteer):

| Field | Type | Puppeteer default | Meaning |
| --- | --- | --- | --- |
| `format` | `PaperFormat` | `'letter'` | `'A4'`, `'Letter'`, `'Legal'`, `'A3'`, ... |
| `landscape` | `boolean` | `false` | Page orientation |
| `printBackground` | `boolean` | `false` | Print background colours and images |
| `margin` | `{ top, right, bottom, left }` | none | CSS lengths, eg. `'15mm'` |
| `scale` | `number` | `1` | `0.1` to `2` |
| `displayHeaderFooter`, `headerTemplate`, `footerTemplate` | `boolean`, `string`, `string` | `false` | Running header and footer; the templates may use `pageNumber`, `totalPages`, `date`, `title` classes |
| `pageRanges` | `string` | all pages | eg. `'1-3'` |
| `preferCSSPageSize` | `boolean` | `false` | Let `@page { size }` in the template win over `format` |

`PdfRenderer.performRender()` calls `page.pdf()` with the config options, then the instance's options, then `path`. A `path` key in the options therefore has no effect: the output file is always the one passed to the render call.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Renderer identity | `IInstanceCheck.__checkInstance__()` on `PuppeteerRenderer`, used by `@PerInstanceCheck` | Compares `JSON.stringify(instanceOptions)` with the first element of the resolve options | none | Override the protected `instanceOptions` getter in a subclass whose constructor takes other options |
| Browser lifetime | `PuppeteerRenderer.dispose()`, called by `DI.dispose()` | Closes the pooled browser, then `AsyncService.dispose()` | none | Override `dispose()` and call `super.dispose()` |

### Renderer identity: share one renderer per option set

Sharing is the default: both functions below use one renderer and one Chromium, because the options are equal.

```ts sample
import { DI } from '@spinajs/di';
import { PdfRenderer } from '@spinajs/templates-pdf';
import { PDFOptions } from 'puppeteer';

const A4: PDFOptions = { format: 'A4', printBackground: true };

export async function printInvoice(html: string, output: string): Promise<void> {
  const renderer = await DI.resolve(PdfRenderer, [A4]);
  await renderer.renderHtmlToFile(html, output, { assetBasePath: './templates/invoice' });
}

export async function printOffer(html: string, output: string): Promise<void> {
  const renderer = await DI.resolve(PdfRenderer, [A4]);
  await renderer.renderHtmlToFile(html, output, { assetBasePath: './templates/offer' });
}
```

## Important behaviour

- **Each distinct option set costs one Chromium** until `DI.dispose()`. Keep the options constant and put per-document values into the template.
- The comparison is on JSON, so key order counts: `{ format, scale }` and `{ scale, format }` build two renderers.
- `dispose()` on a renderer closes the browser for everyone who resolved the same options; their running renders fail. The instance stays cached, and its next render launches a new browser.
- A browser launches on the first render, not on resolve. Resolving a renderer you never use costs nothing.
- Concurrent first renders share one launch. After a failed launch the next render tries again.

## Best practices

- Define each layout once as a `PDFOptions` constant and reuse it.
- Call `DI.dispose()` once at shutdown, or at the end of a script, after the last render settled.

## Patterns and antipatterns

```ts
// Don't: the invoice number makes every option set unique, so every invoice keeps its own Chromium
const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4', displayHeaderFooter: true, footerTemplate: `<span>${invoice.number}</span>` }]);

// Do: constant options; Chromium fills the `title` class from the page's <title>
const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4', displayHeaderFooter: true, footerTemplate: '<span class="title" style="font-size:8px"></span>' }]);
```

## Examples

### Keep one renderer per document preset

DI keeps the instances, so a preset is a constant and a resolve.

```ts sample
import { DI } from '@spinajs/di';
import { PdfRenderer } from '@spinajs/templates-pdf';
import { PDFOptions } from 'puppeteer';

const PRESETS: Record<'invoice' | 'label' | 'report', PDFOptions> = {
  invoice: { format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '20mm', left: '15mm', right: '15mm' } },
  label: { width: '100mm', height: '150mm', printBackground: true },
  report: {
    format: 'A4',
    landscape: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: '<div style="font-size:8px;width:100%;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    margin: { top: '10mm', bottom: '15mm' },
  },
};

export async function print(preset: keyof typeof PRESETS, html: string, output: string): Promise<void> {
  const renderer = await DI.resolve(PdfRenderer, [PRESETS[preset]]);
  await renderer.renderHtmlToFile(html, output, { assetBasePath: './templates/assets' });
}
```

## Related

- [Renderer configuration](02-renderer-configuration.md): launch options of the pooled browser, `templates.pdf.options`.
- [`@spinajs/di` lifetimes](../di/04-lifetimes.md): `@PerInstanceCheck` and `IInstanceCheck`.
- [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/README.md): resolves `PdfRenderer` with the job's `pdfOptions` in a short-lived worker.
