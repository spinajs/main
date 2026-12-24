# Print an A4 invoice with a header, a footer and page numbers

Resolve a `PdfRenderer` with Puppeteer `PDFOptions` that set the paper, the margins and a running header and footer, then render a Pug template into it. Every page of a long invoice gets the document title on top and "Page 2 of 3" at the bottom.

## When to use

- Invoices, statements, offers or contracts must print on A4 (or Letter) with fixed margins.
- A document runs over several pages and each page needs a header, a footer and its page number.
- The table has coloured header rows or shaded totals.

## What you need

- Packages: `@spinajs/templates-pdf` (pulls in `@spinajs/templates`, `@spinajs/templates-puppeteer` and `@spinajs/templates-pug`), and `puppeteer` for the `PDFOptions` type.
- A Chromium Puppeteer can launch; in a container set `templates.pdf.executablePath`, see [Renderer configuration](../02-renderer-configuration.md).
- A folder per document type: `templates/invoice/invoice.pug`.

## Steps

1. Write the template. The `title` element is what the header prints through its `title` class, so each invoice gets its own number in the header without its own options.

```pug title="templates/invoice/invoice.pug"
doctype html
html
  head
    meta(charset='utf-8')
    title= `Invoice ${number}`
    style.
      body { font-family: Arial, sans-serif; font-size: 11pt; }
      table { width: 100%; border-collapse: collapse; }
      th { background: #e8eef7; text-align: left; padding: 2mm; }
      td { padding: 2mm; border-bottom: 1px solid #ddd; }
      tr { break-inside: avoid; }
  body
    h1= __('Invoice') + ' ' + number
    p #{customer.name}, #{customer.address}
    table
      thead
        tr
          th= __('Item')
          th= __('Qty')
          th= __('Price')
      tbody
        each line in lines
          tr
            td= line.name
            td= line.qty
            td= line.price.toFixed(2)
```

2. Define the layout once, as a constant, and render with it. `invoice.pdf` names the output format: the renderer compiles `invoice.pug` from the same folder.

```ts sample
import '@spinajs/templates-pdf';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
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
  // the header and the footer are drawn inside the top and bottom margins
  margin: { top: '25mm', bottom: '20mm', left: '15mm', right: '15mm' },
  displayHeaderFooter: true,
  headerTemplate: '<div style="font-size:9px;width:100%;padding:0 15mm;color:#555">ACME Ltd. | <span class="title"></span></div>',
  footerTemplate:
    '<div style="font-size:9px;width:100%;padding:0 15mm;text-align:right;color:#555">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
};

export async function printInvoice(invoice: IInvoice, language: string): Promise<string> {
  const output = `./storage/invoices/${invoice.number.replace(/\//g, '-')}.pdf`;
  ensureParentDir(output);

  const renderer = await DI.resolve(PdfRenderer, [INVOICE_PDF]);
  await renderer.renderToFile('./templates/invoice/invoice.pdf', invoice, output, language);

  return output;
}

async function main() {
  await DI.resolve(Configuration);

  const file = await printInvoice(
    {
      number: 'FV/2026/117',
      customer: { name: 'Alice Smith', address: '1 Market Street, Springfield' },
      lines: [
        { name: 'Desk lamp', qty: 2, price: 49 },
        { name: 'Office chair', qty: 1, price: 289.9 },
      ],
    },
    'en',
  );
  console.log(file);

  // closes the Chromium of every renderer DI built
  await DI.dispose();
}

void main();
```

3. Run it and open `storage/invoices/FV-2026-117.pdf`. Long invoices break between rows, and Chromium repeats the `thead` row on every page.

## How it works

1. `DI.resolve(PdfRenderer, [INVOICE_PDF])` builds a renderer that holds these options. `PdfRenderer` is `@PerInstanceCheck()`: a later resolve with the same options returns the same cached instance, and its Chromium.
2. `renderToFile()` starts a local asset server for `templates/invoice`, opens a page in the pooled Chromium and compiles `invoice.pug` with the model and the `language`. The `__()` helper translates in that language.
3. `PdfRenderer.performRender()` calls `page.pdf()` with `templates.pdf.options` from config, then `INVOICE_PDF` over it, then `path` set to the output file.
4. Chromium lays out the pages and fills `title`, `pageNumber` and `totalPages` in the header and footer of each page. `date` and `url` are the other classes it fills.

The full flow is in [Rendering PDFs](../01-rendering-pdfs.md#how-it-works). Option fields and renderer lifetimes are in [Renderer instances and PDF options](../03-renderer-instances-and-pdf-options.md).

## Variations

- **The same layout for every `.pdf` path of `Templates`.** `templates.pdf.options` applies to every render, also to `Templates.renderToFile('x.pdf', ...)`, whose renderer has no options of its own. Options passed to `DI.resolve()` override its keys.

```ts title="src/config/pdf.ts"
export default {
  templates: {
    pdf: {
      options: {
        format: 'A4',
        printBackground: true,
        margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
      },
    },
  },
};
```

- **Paper size from CSS.** Put `@page { size: A5; margin: 10mm; }` in the template and pass `preferCSSPageSize: true`; the template then wins over `format`.
- **Labels and odd sizes.** `{ width: '100mm', height: '150mm' }` replaces `format`; `landscape: true` turns the page; `pageRanges: '1'` prints the first page only.
- **Bookmarks.** `outline: true` makes Chromium build a PDF outline from the headings. Puppeteer marks it experimental.
- **Preview from a terminal.** `spinajs render-pdf templates/invoice/invoice.pug -t -m fixtures/invoice.json -l en -o out/preview.pdf` prints A4 with backgrounds. It passes only `format`, `landscape` and `scale`, so margins and the header come from `templates.pdf.options` only. See [`render-pdf` command](../05-render-pdf-command.md).

## Pitfalls

- **Per-document values in `PDFOptions` cost a browser each.** Every distinct options object builds and caches its own renderer with its own Chromium until `DI.dispose()`. Keep the options constant and pass per-document text through the template, as the `title` trick above does.
- **The header and footer are separate documents.** The page's CSS does not reach them and their default font is tiny: style them inline. They cannot load URLs; embed an image as a `data:` URI, see [Use your own fonts and images in a PDF](02-use-fonts-and-images.md).
- **Margins too small hide the header.** The header and footer live inside `margin.top` and `margin.bottom`. Without margins they overlap the content or are cut off.
- **A footer alone still prints a default header.** With `displayHeaderFooter: true`, an unset `headerTemplate` prints Chromium's date and title. Pass `headerTemplate: '<span></span>'` to leave it empty.
- **No `printBackground`, no shading.** Without it Chromium drops background colours and images, like the `th` background above.
- **The output folder must exist.** `PdfRenderer` does not create it; call `ensureParentDir()` first.

## See also

- [Renderer instances and PDF options](../03-renderer-instances-and-pdf-options.md)
- [Renderer configuration](../02-renderer-configuration.md)
- [Translation helpers](../../templates-pug/02-translation-helpers.md)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
- [Use your own fonts and images in a PDF](02-use-fonts-and-images.md)
