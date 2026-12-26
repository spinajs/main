# Send a generated PDF as an HTTP download

Render the PDF per request into a temporary file of a local file provider, then answer with a `FileResponse` that sends it as an attachment and deletes it afterwards. The browser saves `invoice-2026-0042.pdf`; the server keeps nothing.

## When to use

- Users click "Download PDF" and the document must reflect the data at that moment.
- The document renders in a few seconds; longer renders belong in a [background job](../../queue-templates-pdf/01-scheduling-render-jobs.md).
- Generated files must not pile up on the server.

## What you need

- Packages: `@spinajs/templates-pdf`, `@spinajs/http`, `@spinajs/fs`, and `puppeteer` for the `PDFOptions` type.
- A local (`fsNative`) provider for the temporary files, in `fs.providers` ([Providers and configuration](../../fs/01-providers-and-configuration.md)).
- The invoice template of [Print an A4 invoice with a header, a footer and page numbers](01-print-an-invoice-with-header-footer-and-page-numbers.md).

## Steps

1. Add the provider:

```ts title="src/config/files.ts"
import { join } from 'node:path';

export default {
  fs: {
    providers: [{ service: 'fsNative', name: 'pdf-downloads', basePath: join(process.cwd(), 'data', 'pdf-downloads') }],
  },
};
```

2. Render into a unique file name of that provider and return a `FileResponse` for it. `deleteAfterDownload` removes the file once it was sent.

```ts sample
import '@spinajs/templates-pdf';
import { DI } from '@spinajs/di';
import { getFs } from '@spinajs/fs';
import { BaseController, BasePath, FileResponse, Get, Param } from '@spinajs/http';
import { ensureParentDir } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';
import { PDFOptions } from 'puppeteer';

interface IInvoice {
  number: string;
  customer: { name: string; address: string };
  lines: { name: string; qty: number; price: number }[];
}

const INVOICE_PDF: PDFOptions = {
  format: 'A4',
  printBackground: true,
  margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
};

async function loadInvoice(number: string): Promise<IInvoice> {
  return { number, customer: { name: 'Alice Smith', address: '1 Market Street, Springfield' }, lines: [{ name: 'Desk lamp', qty: 2, price: 49 }] };
}

@BasePath('invoices')
export class InvoicePdfController extends BaseController {
  /** GET /invoices/2026-0042/pdf → attachment "invoice-2026-0042.pdf" */
  @Get(':number/pdf', { number: { type: 'string', pattern: '^\\d{4}-\\d{4}$' } })
  public async pdf(@Param() number: string) {
    const downloads = getFs('pdf-downloads');
    const name = downloads.tmpname('.pdf');
    const target = downloads.resolvePath(name);
    ensureParentDir(target);

    const renderer = await DI.resolve(PdfRenderer, [INVOICE_PDF]);
    try {
      await renderer.renderToFile('./templates/invoice/invoice.pdf', await loadInvoice(number), target);
    } catch (err) {
      await downloads.rm(name).catch(() => undefined);
      throw err;
    }

    return new FileResponse({
      provider: 'pdf-downloads',
      path: name,
      filename: `invoice-${number}.pdf`,
      mimeType: 'application/pdf',
      deleteAfterDownload: true,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}
```

3. Try it:

```sh
curl -OJ localhost:3000/invoices/2026-0042/pdf    # 200, saved as invoice-2026-0042.pdf
ls data/pdf-downloads                             # empty again
```

## How it works

1. `tmpname('.pdf')` returns a UUID file name, so parallel requests never write the same file. `resolvePath()` turns it into the absolute path under the provider's `basePath`, which `PdfRenderer` writes to.
2. `DI.resolve(PdfRenderer, [INVOICE_PDF])` returns the same cached renderer on every request, because the options are the same. All requests share its Chromium; each render runs in its own page, so concurrent downloads render in parallel.
3. `FileResponse` checks that the file exists, sends it with `Content-Disposition: attachment` and the given name, then removes it because of `deleteAfterDownload`.
4. A render error removes any partial file and goes to the HTTP error handler, like any error thrown by an action.

Sending files is covered in [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md) and [Responses](../../http/10-responses.md#file-responses).

## Variations

- **Open in the browser.** `disposition: 'inline'` shows the PDF in the browser's viewer instead of saving it. Keep the file then, see the pitfall on ranges below.
- **The user's language.** Pass a language as the fourth argument of `renderToFile()`. Without one, the Pug helpers use the request's language when [`@spinajs/intl-http`](../../intl-http/README.md) stores it, else `intl.defaultLocale`; see [Translation helpers](../../templates-pug/02-translation-helpers.md).
- **Render once, download many times.** Write to a fixed name on a permanent provider (`invoices`, `${number}.pdf`) and serve it later without rendering, as in [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md).
- **Long documents.** Render in a worker process with `scheduleRenderPdf()` from [`@spinajs/queue-templates-pdf`](../../queue-templates-pdf/01-scheduling-render-jobs.md), answer with the job id, and let the client poll for the file.

## Pitfalls

- **The provider must be local.** `PdfRenderer` writes to a path on this machine. For S3 or FTP, render to a temporary local file and `upload()` it to the provider, as the queue worker does.
- **Nothing is sent until the PDF is complete.** The client waits for the whole render. Keep `templates.pdf.renderTimeout` below your HTTP request deadline, see [Stay responsive under load](../../http/recipes/08-stay-responsive-under-load.md).
- **Every request opens a Chromium page.** Many parallel downloads use a lot of memory. Limit the route, see [Rate-limit expensive routes](../../http/recipes/06-rate-limit-routes.md).
- **Per-request `PDFOptions` start a browser each.** Each distinct options object builds and caches its own renderer with its own Chromium. Keep the options constant.
- **`deleteAfterDownload` runs after any answer, a `206` too.** A viewer that asks for byte ranges gets `404` on its second request. For inline viewing keep the file and remove old ones with a scheduled task.
- **Validate the route parameter.** The `pattern` above keeps the number from carrying a path or markup into the template.

## See also

- [Serve files and generated downloads](../../http/recipes/05-serve-files-and-downloads.md)
- [Renderer instances and PDF options](../03-renderer-instances-and-pdf-options.md)
- [Print an A4 invoice with a header, a footer and page numbers](01-print-an-invoice-with-header-footer-and-page-numbers.md)
- [`@spinajs/queue-templates-pdf`](../../queue-templates-pdf/README.md)
