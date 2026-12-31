---
"@spinajs/templates-puppeteer": patch
"@spinajs/templates-pdf": patch
"@spinajs/templates-image": patch
"@spinajs/templates-mjml": patch
"@spinajs/http-swagger": patch
---

`PdfRenderer`, `ImageRenderer`, `MjmlRenderer` and your own `PuppeteerRenderer` subclasses render when you resolve them directly, also when nothing resolved `Templates` before. Before, the first render failed with a `TypeError`. `SwaggerService.buildSpec()` works the same way before `Controllers` is resolved.

A PDF or image template can be named by an `fs://` URI: `fs://mail/invoice.pdf` compiles `fs://mail/invoice.pug`. Such a template has no local asset folder, so give its images and styles full URLs or inline them.
