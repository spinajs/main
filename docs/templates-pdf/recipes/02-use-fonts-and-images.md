# Use your own fonts and images in a PDF

Keep the stylesheet, web fonts and logo next to the template and load them through the renderer's local asset server. The PDF then uses your brand font on any machine, and a logo in the running header too.

## When to use

- The document must use a brand font, or a font with glyphs the server lacks (Polish, Czech, CJK).
- The template shows a logo, a signature, a stamp or product photos.
- PDFs come out right on a developer machine but show boxes or a fallback font in a container.

## What you need

- Packages: `@spinajs/templates-pdf`, and `puppeteer` for the `PDFOptions` type.
- One folder per document type, holding only what the page may load:

```text
templates/invoice/
  invoice.pug
  invoice.css
  logo.png
  paid.svg
  fonts/Inter-Regular.woff2
  fonts/Inter-Bold.woff2
```

## Steps

1. Load the stylesheet and images through `__http_template_address__`, the address of the asset server that serves the template's folder for this render. The `|| ''` fallback keeps the template working where that variable is not set, as in the `render-pdf` preview.

```pug title="templates/invoice/invoice.pug"
doctype html
- const assets = __http_template_address__ || ''
html
  head
    meta(charset='utf-8')
    link(rel='stylesheet' href=`${assets}/invoice.css`)
  body
    img.logo(src=`${assets}/logo.png` alt='ACME')
    h1 Invoice #{number}
    if paid
      .stamp
```

2. Declare the fonts in the stylesheet. Its relative URLs resolve against the stylesheet's own address, so `fonts/...` comes from the same asset server.

```css
/* templates/invoice/invoice.css */
@font-face {
  font-family: 'Inter';
  src: url('fonts/Inter-Regular.woff2') format('woff2');
  font-weight: 400;
}
@font-face {
  font-family: 'Inter';
  src: url('fonts/Inter-Bold.woff2') format('woff2');
  font-weight: 700;
}
body { font-family: 'Inter', sans-serif; }
.logo { height: 18mm; }
/* a background image prints only with printBackground: true */
.stamp { width: 40mm; height: 40mm; background: url('paid.svg') no-repeat center / contain; }
```

3. Embed the header logo as a `data:` URI. The header is rendered apart from the page and loads no URLs, not even from the asset server.

```ts sample
import '@spinajs/templates-pdf';
import { readFileSync } from 'fs';
import { DI } from '@spinajs/di';
import { ensureParentDir } from '@spinajs/templates';
import { PdfRenderer } from '@spinajs/templates-pdf';
import { PDFOptions } from 'puppeteer';

const logo = readFileSync('./templates/invoice/logo.png').toString('base64');

const BRANDED_A4: PDFOptions = {
  format: 'A4',
  printBackground: true,
  margin: { top: '28mm', bottom: '15mm', left: '15mm', right: '15mm' },
  displayHeaderFooter: true,
  headerTemplate: `<div style="width:100%;padding:0 15mm"><img src="data:image/png;base64,${logo}" style="height:12mm"></div>`,
  footerTemplate: '<span></span>',
};

export async function printBrandedInvoice(invoice: { number: string; paid: boolean }, output: string): Promise<void> {
  ensureParentDir(output);

  const renderer = await DI.resolve(PdfRenderer, [BRANDED_A4]);
  await renderer.renderToFile('./templates/invoice/invoice.pdf', invoice, output);
}
```

## How it works

1. For each render, `LocalAssetServer` serves the template's folder on `127.0.0.1` at a port the OS assigns, or a random one from `templates.pdf.static.portRange`. The port and the address reach the template as `__http_template_port__` and `__http_template_address__`.
2. `page.setContent()` loads the compiled HTML and waits for the page's `load` event, so the stylesheet and the images have loaded when it returns.
3. `page.pdf()` waits for `document.fonts.ready` before printing (Puppeteer's `waitForFonts`, on by default), so text is never printed in a fallback font while a web font is still loading.
4. The asset server closes after the render. The pooled Chromium stays open.

Asset loading in both render modes is described in [Rendering PDFs](../01-rendering-pdfs.md#important-behaviour).

## Variations

- **HTML from another engine.** `renderHtmlToFile(html, output, { assetBasePath: './templates/reports' })` injects `<base href>` pointing at the asset server, so plain relative URLs like `logo.png` resolve. See [Print HTML produced by another engine](../01-rendering-pdfs.md#print-html-produced-by-another-engine).
- **Images from file storage.** Put a URL in the model, eg. `await getFs('products').signedUrl(photo.path)` from `@spinajs/fs`, for providers that issue signed URLs. Chromium fetches it over the network, so keep `templates.pdf.navigationTimeout` short to fail fast when the store is down.
- **Small images inline.** A `data:` URI in the model needs no server at all; use it for signatures or QR codes generated per document.
- **Refuse to print with a missing asset.** A broken logo does not fail the render. Subclass the renderer to fail instead, as in [Fail the render when an image or stylesheet is missing](../06-customizing-the-pdf-renderer.md#fail-the-render-when-an-image-or-stylesheet-is-missing).

## Pitfalls

- **Relative URLs in the template do not resolve.** A `.pdf` template is loaded without a `<base>`, so `img(src='logo.png')` prints nothing. Prefix the asset address, as in step 1.
- **`url()` in an inline `style.` block does not resolve either.** It has no stylesheet address to be relative to. Keep `@font-face` in a served `.css` file, or write `url('#{assets}/fonts/Inter-Regular.woff2')`.
- **The `render-pdf` preview has no asset address.** In template mode (`-t`) the command renders the template to HTML first and prints it in HTML mode, so `__http_template_address__` is not set. The injected `<base href>` points at the asset server instead, so with the fallback `/logo.png` still resolves.
- **The whole folder is served.** The page can load every file in it, with CORS enabled, on loopback only. Keep nothing but the template's assets there.
- **A container has few fonts.** Text in a font the page does not load falls back to a system font, and missing glyphs print as boxes. Ship the font as a web font, as above.

## See also

- [Rendering PDFs](../01-rendering-pdfs.md)
- [Renderer configuration](../02-renderer-configuration.md)
- [Print an A4 invoice with a header, a footer and page numbers](01-print-an-invoice-with-header-footer-and-page-numbers.md)
- [Send a generated PDF as an HTTP download](03-send-a-pdf-as-a-download.md)
