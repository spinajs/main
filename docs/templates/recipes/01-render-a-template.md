# Render a template to a string or a file

Inject `Templates` and call it with a template path and a model. The file extension picks the engine, so one service renders an HTML mail with Handlebars, an invoice PDF and a CSV export without knowing which library does the work.

## When to use

- A service builds HTML for a mail, a page or a preview.
- A feature writes a document to disk: a PDF invoice, an Excel or CSV export, a PNG card.
- You want to swap or add an engine later without touching the code that renders.

## What you need

- Packages: `@spinajs/templates` and at least one engine package. `@spinajs/templates` ships **no** engine.

| Output | Engine package | Template file | To a string |
| --- | --- | --- | --- |
| HTML or text with Handlebars | [`@spinajs/templates-handlebars`](../../templates-handlebars/README.md) | `.handlebars` | yes |
| HTML with Pug | [`@spinajs/templates-pug`](../../templates-pug/README.md) | `.pug` | yes |
| Responsive mail HTML | [`@spinajs/templates-mjml`](../../template-mjml/README.md) | `.mjml` | yes |
| CSV | [`@spinajs/templates-csv`](../../templates-csv/README.md) | none, built from the model | yes |
| Excel | [`@spinajs/templates-xlsx`](../../templates-xlsx/README.md) | `.xlsx` | no, file only |
| PDF | [`@spinajs/templates-pdf`](../../templates-pdf/README.md) | `.pug` next to the `.pdf` name | no, file only |
| PNG and other screenshots | [`@spinajs/templates-image`](../../templates-image/README.md) | `.pug` next to the image name | no, file only |

## Steps

1. Import every engine module once, in your entry file, before anything resolves `Templates`. The import registers the engine.
2. Inject `Templates` with `@Autoinject(Templates)`.
3. Call `render()` for a string or `renderToFile()` for a file. The extension of the template path selects the engine.
4. Call `compile()` or `compileToFile()` with the engine's type name when the path does not name the engine, as for CSV.
5. Pass the language as the third argument (`render`) or fourth (`renderToFile`). Engines with translation helpers use it.

```ts sample
import '@spinajs/templates-handlebars';
import '@spinajs/templates-csv';
import '@spinajs/templates-pdf';
import { Autoinject, DI } from '@spinajs/di';
import { ensureParentDir, Templates } from '@spinajs/templates';

interface IOrder {
  id: number;
  customer: string;
  total: number;
}

class OrderDocuments {
  @Autoinject(Templates)
  protected Templates: Templates;

  public async confirmationHtml(order: IOrder, language: string): Promise<string> {
    return await this.Templates.render('./views/orders/confirmation.handlebars', order, language);
  }

  public async invoicePdf(order: IOrder, language: string): Promise<string> {
    const output = `./out/invoices/${order.id}.pdf`;
    ensureParentDir(output);

    // `invoice.pdf` names the output format: the PDF engine compiles ./views/orders/invoice.pug
    await this.Templates.renderToFile('./views/orders/invoice.pdf', order, output, language);
    return output;
  }

  public async exportCsv(orders: IOrder[]): Promise<void> {
    await this.Templates.compileToFile('orders', 'csv', { fields: ['id', 'customer', 'total'], data: orders }, './out/orders.csv');
  }
}

async function main() {
  const documents = await DI.resolve(OrderDocuments);
  const order = { id: 1042, customer: 'Alice', total: 120.5 };

  console.log(await documents.confirmationHtml(order, 'en'));
  console.log(await documents.invoicePdf(order, 'pl'));
  await documents.exportCsv([order]);
}

void main();
```

## How it works

- Each engine package registers a `TemplateRenderer` subclass with a `Type` (`handlebars`, `pdf`, `csv`) and an `Extension` (`.handlebars`, `.pdf`, `.csv`). `Templates` collects all of them once, when it is first resolved.
- `render()` and `renderToFile()` take the first renderer whose `Extension` equals `path.extname(template)`. `compile()` and `compileToFile()` take the first whose `Type` equals the second argument. No match throws `InvalidOperation`.
- Every call runs inside a perf span, `template.render` or `template.compile`, labelled with the engine. A failed render is recorded with its error, then rethrown.
- The template is a local path, relative to the working directory, or an `fs://<provider>/<path>` URI. See [Keep templates in storage and edit them without a restart](02-templates-in-storage.md).

The full API and the shipped renderer list are in [Rendering templates](../01-rendering-templates.md).

## Variations

- **Check that an engine is installed.** `templates.getRendererFor('.pdf')` returns the renderer or `undefined`, without rendering.
- **List every engine by extension.** `TemplateRenderer` maps by its extension, so `@Autoinject(TemplateRenderer, { mapFunc: (r: TemplateRenderer) => r.ServiceName })` on a `Map<string, TemplateRenderer>` property gives a lookup table. See [Custom renderers](../06-custom-renderers.md#pick-a-renderer-by-name-from-a-map).
- **Answer an HTTP request with a page.** `@spinajs/http` renders HTML responses through the same service: see `TemplateResponse` in [HTTP responses](../../http/10-responses.md).
- **Send it as a mail.** `@spinajs/email-smtp-transport` renders the mail's template through `Templates`; see [`@spinajs/email`](../../email/README.md).
- **Try a template from a terminal.** List the module that imports your engines in [`system.cli.imports`](../09-cli-command-and-helpers.md#configuration); then `spinajs template-render ./views/orders/confirmation.handlebars -m ./fixtures/order.json -l pl` prints the output; add `-f <file>` for file-only engines. See [CLI command and helpers](../09-cli-command-and-helpers.md).

## Pitfalls

- **The path needs an extension.** `render('views/orders/confirmation', ...)` throws `InvalidOperation`, because `extname()` returns an empty string. Use `compile()` with a type, or add a default extension in a [`Templates` subclass](../08-replacing-the-templates-service.md).
- **Engines imported after the first resolve are ignored.** The renderer list is filled once. Import all engines in the entry file.
- **File-only engines reject `render()`.** PDF, image and Excel renderers throw `NotSupported` from `render()` and `compile()`; use the `...ToFile` methods.
- **Two engines for one extension do not merge.** The first registered wins. To take over an extension, see [Change or replace a shipped engine](04-change-a-shipped-engine.md).
- **Not every engine creates the output folder.** Call `ensureParentDir(output)` before `renderToFile()`, as the sample does.

## See also

- [Rendering templates](../01-rendering-templates.md)
- [Template sources](../02-template-sources.md)
- [Render documents in background jobs](05-render-in-background-jobs.md)
- [Add your own template engine or output format](03-add-an-engine.md)
