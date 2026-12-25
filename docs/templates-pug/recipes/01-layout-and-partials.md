# Build pug pages from one layout and shared partials

Write the page frame once, in a layout with named blocks, and let every page or mail fill in only its own blocks. Partials and mixins keep the header, the footer and repeated markup in one file each, and the compiled result is cached per page.

## When to use

- Several pages or mails share a frame: `doctype`, `head`, header, footer.
- One piece of markup repeats across templates: a price, an address, a button.
- A page adds to a layout block (an extra stylesheet) instead of replacing it.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/templates-pug`.
- Templates on a local disk or a local `fs://` provider. Pug resolves `extends` and `include` against the file system, see [Pitfalls](#pitfalls).
- The `templates.pug` config key: it is passed to every `pug.compileFile()` call. See [Rendering pug templates](../01-rendering-pug-templates.md#configuration).

## Steps

1. Set `basedir` in `templates.pug`, so templates can name layouts and partials by an absolute path (`/layouts/main`) that does not depend on their own folder.

```ts title="config/templates.ts"
import { join } from 'path';

export default {
  templates: {
    pug: {
      basedir: join(process.cwd(), 'views'),
    },
  },
};
```

2. Write the layout. Each `block` is a slot a page can replace, append to or prepend to; the indented content is the default.

```pug title="views/layouts/main.pug"
doctype html
html
  head
    meta(charset='utf-8')
    title
      block title
        | Acme
    block head
      link(rel='stylesheet' href='/css/site.css')
  body
    include /partials/header
    main
      block content
    include /partials/footer
```

3. Write the partials and a mixin file. Partials see the same locals as the page, translation helpers included.

```pug title="views/partials/header.pug"
header
  a(href='/') Acme
```

```pug title="views/partials/footer.pug"
footer
  p= __('Questions? Write to %s', supportEmail)
```

```pug title="views/mixins/money.pug"
mixin money(amount, currency)
  span.money= amount.toFixed(2) + ' ' + currency
```

4. Write the page. `extends` must be the first line; at the top level a child template holds only blocks, mixin definitions and includes of mixin files.

```pug title="views/orders/confirmation.pug"
extends /layouts/main
include /mixins/money

block title
  | #{__('Order %s', order.number)}

block append head
  link(rel='stylesheet' href='/css/orders.css')

block content
  h1= __('Thank you, %s', customerName)
  table
    each line in order.lines
      tr
        td= line.name
        td
          +money(line.price, order.currency)
  p
    strong= __('Total')
    +money(order.total, order.currency)
```

5. Render the page. Only the page is named; the layout, partials and mixins come with it.

```ts sample
import '@spinajs/templates-pug';
import { Autoinject, DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

interface IOrderLine {
  name: string;
  price: number;
}

interface IOrder {
  number: string;
  currency: string;
  total: number;
  lines: IOrderLine[];
}

class OrderPages {
  @Autoinject(Templates)
  protected Templates: Templates;

  public async confirmation(order: IOrder, customerName: string, language: string): Promise<string> {
    return await this.Templates.render(
      './views/orders/confirmation.pug',
      { order, customerName, supportEmail: 'support@acme.com' },
      language,
    );
  }
}

async function main() {
  const pages = await DI.resolve(OrderPages);
  const order = { number: 'A-1042', currency: 'EUR', total: 24, lines: [{ name: 'Mug', price: 12 }, { name: 'Cap', price: 12 }] };

  console.log(await pages.confirmation(order, 'Alice', 'en'));
}

void main();
```

## How it works

- `PugRenderer.compile()` calls `pug.compileFile(path, templates.pug)`. Pug reads the page, its layout and every include at compile time and produces one function for the whole page. See [Rendering pug templates](../01-rendering-pug-templates.md#how-it-works).
- A path that starts with `/` resolves against `basedir`; without `basedir` pug throws `the "basedir" option is required to use includes and extends with "absolute" paths`. A relative path (`include ../partials/footer`) resolves against the folder of the file that contains it.
- `block append` and `block prepend` keep the layout's default content and add to it; a plain `block` replaces it.
- The compiled function is cached under the page's path by `TemplateRenderer.withCache()`, so in `cache` mode the layout and partials are read once per page, not once per render. One compiled page serves every language: only the translation helpers change per render.
- The cache mode comes from `templates.cache.mode` of `@spinajs/templates`: unset means `always` (recompile on each render) when `configuration.isDevelopment` is `true`, and `cache` otherwise. See [Compiled template cache](../../templates/03-compiled-template-cache.md).

## Variations

- **Serve the page from an HTTP action.** `new TemplateResponse('orders/confirmation.pug', model)` renders a file of the `__fs_http_templates__` provider. Point that provider at the same `views` folder as `basedir`. See [HTTP responses](../../http/10-responses.md).
- **Use the layout for mail bodies.** A mail template is a `.pug` file like any other, so it can `extends /layouts/mail`. See [Send a templated email](../../email/recipes/01-send-a-templated-email.md).
- **Print it to PDF.** The PDF engine compiles a `.pug` template through this renderer, so layouts and partials work there too. See [`@spinajs/templates-pdf`](../../templates-pdf/README.md).
- **Drop compiled pages without a restart.** `revalidate` mode does not see edits to a layout or partial. A subclass can clear the protected `Cache` map, for example from an admin action after a template deploy.

```ts sample
import '@spinajs/templates-pug';
import { DI, Injectable } from '@spinajs/di';
import { TemplateRenderer, Templates } from '@spinajs/templates';
import { PugRenderer } from '@spinajs/templates-pug';

@Injectable(TemplateRenderer)
class ReloadablePugRenderer extends PugRenderer {
  public forgetCompiledTemplates(): void {
    this.Cache.clear();
  }
}

// PugRenderer comes first for `.pug`; remove it so the subclass handles those files
DI.unregister(PugRenderer);

async function reloadTemplates(): Promise<void> {
  const templates = await DI.resolve(Templates);
  const renderer = templates.getRendererFor('.pug') as ReloadablePugRenderer;

  renderer.forgetCompiledTemplates();
}

void reloadTemplates();
```

- **Try a page from a terminal.** List a module that imports `@spinajs/templates-pug` in [`system.cli.imports`](../../templates/09-cli-command-and-helpers.md#configuration); then `spinajs template-render ./views/orders/confirmation.pug -m ./fixtures/order.json -l pl` prints the HTML. See [CLI command and helpers](../../templates/09-cli-command-and-helpers.md).

## Pitfalls

- **Layouts and partials on a remote provider.** A template from S3 or FTP is downloaded alone to a temp file, so its `extends` and `include` find nothing. Keep templates that include other files on a local disk or a local provider, or keep only the pages remote and point `basedir` at a local folder.
- **Editing a partial in `cache` or `revalidate` mode.** The cache key and the change token cover the page only. Restart, use `always` while you work on layouts, or clear the cache as shown above.
- **Setting `templates.pug.cache`.** Pug then keeps its own cache by file name, and `revalidate` and `always` keep getting the old compile. Leave it unset; `templates.cache.mode` controls caching.
- **Content outside blocks in a child template.** Pug rejects top-level markup in a file that `extends` another (`Only named blocks and mixins can appear at the top level of an extending template`). Put it inside a `block`.
- **A relative `basedir`.** It resolves against the process working directory, like relative template paths. Build it with `join(process.cwd(), ...)` or use an absolute path.

## See also

- [Rendering pug templates](../01-rendering-pug-templates.md)
- [Give templates helpers and print user content safely](02-helpers-and-safe-output.md)
- [Keep templates in storage and edit them without a restart](../../templates/recipes/02-templates-in-storage.md)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
