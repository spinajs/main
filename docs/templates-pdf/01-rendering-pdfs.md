# Rendering PDFs

`PdfRenderer` prints a page in headless Chromium to a PDF file. Feed it a template (template mode) or a ready HTML string (HTML mode).

| Entry point | Input | PDF options | Use it when |
| --- | --- | --- | --- |
| `Templates.renderToFile(template, model, filePath, language?, options?)` | A path ending in `.pdf`; the sibling `.pug` file is compiled | `templates.pdf.options` | The app already renders other formats through `Templates` |
| `Templates.compileToFile(template, 'pdf', model, filePath, language?, options?)` | A `.pdf` path as above, or the path of a source template (`invoice.pug`, `invoice.handlebars`), compiled as it is | `templates.pdf.options` | The template is not Pug, or you have its real path |
| `PdfRenderer.renderToFile(template, model, filePath, language?, options?)` | Same as `Templates.compileToFile()` | The `PDFOptions` the renderer was resolved with | You need a paper format, margins, header or footer |
| `PdfRenderer.renderHtmlToFile(html, filePath, options?)` | An HTML string | The `PDFOptions` the renderer was resolved with | The HTML comes from another engine, a CMS or a test fixture |

## How it works

Template mode, started by `Templates.renderToFile('templates/invoice.pdf', model, 'out/invoice.pdf')`:

1. `Templates.renderToFile()` picks the renderer whose `Extension` is `.pdf` (`PdfRenderer`). No such renderer throws `InvalidOperation`. The call runs inside a `Perf.measure('template.render')` span labelled `engine: 'pdf'`.
2. `PuppeteerRenderer.renderToFile()` takes the template's directory as the asset base and calls `renderContentToFile()`; an `fs://` template has none, so give its images and styles full URLs or inline them.
3. Phase `starting`: `LocalAssetServer.serve()` starts an Express static server for the asset base on `127.0.0.1`, on a port the OS assigns, or a random one from `templates.pdf.static.portRange`.
4. `BrowserPool.acquire()` returns the pooled Chromium, launching it on first use; `browser.newPage()` opens a fresh page.
5. `armRenderWatchdog()` and `configurePageTimeouts()` arm the timeouts; `addPageEventListeners()` logs the page's console, errors and responses.
6. Phase `preparing`: `page.setBypassCSP(true)`, then `Templates.render()` compiles `templates/invoice.pug` with the model plus `__http_template_port__` and `__http_template_address__`.
7. Phase `loading`: `page.setContent()` loads the compiled HTML and its resources.
8. Phase `rendering`: `PdfRenderer.performRender()` calls `page.pdf({ ...config options, ...pdfOptions, path: filePath })`; `path` is always the output file.
9. Phase `done`. The page and the asset server close; the browser stays open for the next render.

An error in steps 3 to 8 is logged, reported as phase `failed` and rethrown. HTML mode (`renderHtmlToFile()`) runs the same steps, but step 6 sets the viewport (when given) and inserts `<base href="http://127.0.0.1:<port>/">` into the HTML instead of compiling a template.

```mermaid
sequenceDiagram
  participant App
  participant Templates
  participant Pdf as PdfRenderer
  participant Assets as LocalAssetServer
  participant Pool as BrowserPool
  participant Pug as Pug renderer
  App->>Templates: renderToFile('invoice.pdf', model, out)
  Templates->>Pdf: renderToFile(...)
  Pdf->>Assets: serve(templateDir)
  Pdf->>Pool: acquire()
  Pool-->>Pdf: Browser
  Pdf->>Templates: render('invoice.pug', model + __http_template_address__)
  Templates->>Pug: render(...)
  Pug-->>Pdf: HTML
  Pdf->>Pdf: page.setContent(HTML), performRender() -> page.pdf()
  Pdf->>Assets: close(server)
  Pdf-->>App: PDF written to out
```

## Configuration

The renderer reads `templates.pdf`; see [Renderer configuration](02-renderer-configuration.md). Template lookup and the compiled-template cache (`templates.cache.mode`) belong to [`@spinajs/templates`](../templates/README.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `PdfRenderer` | `TemplateRenderer` (list) and `PdfRenderer` (self), `@PerInstanceCheck` | `PdfRenderer` | `ImageRenderer` (`@spinajs/templates-image`) for screenshots | [Extending the renderer](06-customizing-the-pdf-renderer.md) |
| `Templates` | `Templates`, singleton, injected lazily into the renderer | `Templates` | none | Compiles the `.pug` source; see [`@spinajs/templates`](../templates/README.md) |
| Template engine for the source | `TemplateRenderer` with the source path's extension; `.pug` for a `.pdf` path | Pug (`@spinajs/templates-pug`) | Any registered text engine | Pass a path with that engine's extension to `compileToFile()` or `PdfRenderer.renderToFile()` |

## Important behaviour

- A path that names the **output** format compiles the Pug file next to it: `invoice.pdf` reads `invoice.pug`. A path with the extension of a registered text engine is compiled as it is: `Templates.compileToFile('invoice.handlebars', 'pdf', ...)` reads `invoice.handlebars`. Any other extension gets `.pug` appended: `invoice.v2` reads `invoice.v2.pug`.
- Through `Templates`, `PdfRenderer` has no constructor `PDFOptions`, so only `templates.pdf.options` applies; when it is empty Puppeteer defaults apply (Letter paper, no background colours or images). Set `templates.pdf.options` or resolve the renderer with options when the layout needs A4 or backgrounds; see [Renderer instances and PDF options](03-renderer-instances-and-pdf-options.md).
- Template mode loads the HTML into `about:blank` without a `<base>`: relative URLs do not resolve. Reference assets with `#{__http_template_address__}/logo.png`.
- HTML mode adds a `<base href>` unless the HTML already declares `<base ...>`. Without `assetBasePath` the page gets no local file.
- The asset server serves the whole asset directory to the page, on loopback only. Keep templates and their assets in a directory that holds nothing else.
- The page runs scripts and may load from any address that [`blockedAddresses`](../templates-puppeteer/06-untrusted-content.md#block-chosen-addresses) does not list, and its Content-Security-Policy is bypassed (`page.setBypassCSP(true)`). For HTML that users write, see [Untrusted content](../templates-puppeteer/06-untrusted-content.md).
- `render()` throws `NotSupported`, so `Templates.render('x.pdf', ...)` and `Templates.compile(..., 'pdf', ...)` reject.
- Missing folders of the output path are created.
- When the model carries a secret, pass its values in `redact`: a failed template compile then reports none of them, in the log lines and progress messages too. A later error, eg. from your own `performRender()`, is logged without the list; only the error a `Templates` call rejects with is redacted then.
- Renders share one Chromium per renderer instance, each in its own page, so concurrent renders run in parallel. Nothing limits their number; see [Cap concurrent renders](../templates-puppeteer/recipes/02-cap-concurrent-renders.md).

## Best practices

- Keep one directory per document type (`templates/invoice/invoice.pug`, `logo.png`, `invoice.css`): it is both the template lookup and the asset base.
- Set `printBackground: true` whenever the template uses coloured tables or a background logo; Chromium drops them otherwise.
- Call `DI.dispose()` at the end of scripts, workers and tests: the pooled Chromium keeps the process alive. Do not dispose the renderer after each document in a server: resolves with equal options share it, and `dispose()` fails the renders still running.

## Patterns and antipatterns

```ts
// Don't: relative URLs do not resolve in template mode, the logo is missing from the PDF
img(src='logo.png')

// Do
img(src=`${__http_template_address__}/logo.png`)
```

```ts
// Don't: renderToFile() picks the engine by the template's extension; Pug writes HTML into invoice.pdf
await templates.renderToFile('templates/invoice.pug', model, 'out/invoice.pdf');

// Do: name the output format, or name the engine
await templates.renderToFile('templates/invoice.pdf', model, 'out/invoice.pdf');
await templates.compileToFile('templates/invoice.pug', 'pdf', model, 'out/invoice.pdf');
```

## Examples

### Print an A4 invoice with backgrounds

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { PdfRenderer } from '@spinajs/templates-pdf';

interface InvoiceModel {
  number: string;
  customer: string;
  lines: { name: string; qty: number; price: number }[];
}

export async function printInvoice(invoice: InvoiceModel, language: string): Promise<string> {
  await DI.resolve(Configuration);

  const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4', printBackground: true, margin: { top: '20mm', bottom: '20mm' } }]);
  const output = `./storage/invoices/${invoice.number.replace(/\//g, '-')}.pdf`;

  // compiles ./templates/invoice/invoice.pug; the browser stays open for the next invoice until DI.dispose()
  await renderer.renderToFile('./templates/invoice/invoice.pdf', invoice, output, language);

  return output;
}
```

### Print a document that carries a secret

`Templates.render()` applies [`redact`](../templates/05-secret-redaction.md) to everything a failed compile reports. The HTML it returns is then printed without the model.

```ts sample
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';

export async function printAccessLetter(name: string, code: string, output: string): Promise<void> {
  const templates = await DI.resolve(Templates);
  const html = await templates.render('./templates/access/letter.pug', { name, code }, 'en', { redact: [code] });

  const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4' }]);
  // relative asset URLs in the template resolve against assetBasePath
  await renderer.renderHtmlToFile(html, output, { assetBasePath: './templates/access' });
}
```

### Print HTML produced by another engine

Compile it yourself when the template uses relative asset URLs: HTML mode adds the `<base href>` that template mode does not.

```ts sample
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';
import '@spinajs/templates-handlebars';

export async function printReport(month: string, rows: { region: string; revenue: number }[]): Promise<void> {
  const templates = await DI.resolve(Templates);
  const html = await templates.render('./templates/reports/monthly.handlebars', { month, rows });

  const renderer = await DI.resolve(PdfRenderer, [{ format: 'A4', landscape: true, printBackground: true }]);
  await renderer.renderHtmlToFile(html, `./storage/reports/${month}.pdf`, {
    // chart.png and report.css next to the template resolve through the injected <base href>
    assetBasePath: './templates/reports',
  });
}
```

## Related

- [Renderer configuration](02-renderer-configuration.md): ports, timeouts and Chromium launch options used in the flow above.
- [Render progress](04-render-progress.md): the phases reported in steps 3 to 9.
- [`@spinajs/templates`](../templates/README.md): `Templates`, the engine lookup and template caching.
- [`@spinajs/templates-pug`](../templates-pug/README.md): the Pug compiler and its `__()` translation helper.
