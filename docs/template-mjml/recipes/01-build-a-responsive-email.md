# Build a responsive email from an MJML template and data

Write the mail once in MJML, fill it from a model with Handlebars, and get HTML that stacks into one column on a phone and keeps two columns on a desktop. This recipe builds an order confirmation in the customer's language, checks the markup while you develop, previews it in a browser and sends it.

## When to use

- A transactional mail (order confirmation, invoice, password reset) must look right in Gmail, Outlook and on phones.
- The mail repeats rows from data, shows parts only for some recipients, or comes in several languages.
- You want broken markup to fail in development and CI, not in a customer's inbox.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/templates-handlebars`, `@spinajs/templates-mjml`, and `@spinajs/intl` for translated phrases.
- Phrase files under `system.dirs.locales` for the `__` helper; see [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md).
- Config key `templates.mjml`, the MJML compiler options; see [Configuration](../01-rendering-mjml-templates.md#configuration).

## Steps

1. Make MJML strict outside production. With the default `'soft'` level a broken tag is only logged as a warning and the mail goes out mangled; `'strict'` makes `render()` reject with `ValidationError`.

```ts sample
const production = process.env.NODE_ENV === 'production';

const config = {
  templates: {
    mjml: {
      validationLevel: production ? 'soft' : 'strict',
      keepComments: false,
    },
  },
};

export default config;
```

2. Write the template. Everything in `{{ }}` is Handlebars and runs before MJML, so `{{#each}}` and `{{#if}}` can repeat or drop whole MJML sections. `mj-attributes` sets the look once; two `mj-column`s side by side stack below MJML's 480px breakpoint. `templates/mail/order-confirmed.mjml`:

```xml
<mjml>
  <mj-head>
    <mj-title>{{__ "Order %s confirmed" orderNo}}</mj-title>
    <mj-preview>{{__ "Order %s confirmed" orderNo}}, {{currency total currencyCode lang}}</mj-preview>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" line-height="22px" color="#1f2933" />
      <mj-button background-color="#2563eb" border-radius="6px" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="#f3f4f6">
    <mj-section background-color="#ffffff">
      <mj-column>
        <mj-text font-size="22px" font-weight="bold">{{__ "Order %s confirmed" orderNo}}</mj-text>
        <mj-text>Hello {{customer.firstName}},</mj-text>
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff">
      <mj-column width="60%">
        <mj-table>
          {{#each items}}
          <tr>
            <td>{{qty}} x {{name}}</td>
            <td align="right">{{currency price ../currencyCode @root.lang}}</td>
          </tr>
          {{/each}}
        </mj-table>
      </mj-column>
      <mj-column width="40%">
        <mj-text align="right" font-weight="bold">{{currency total currencyCode lang}}</mj-text>
        {{#if discountCode}}
        <mj-text align="right" color="#15803d">Code {{discountCode}} applied</mj-text>
        {{/if}}
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff">
      <mj-column>
        <mj-button href="{{trackingUrl}}">{{__ "Track your parcel"}}</mj-button>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>
```

`lang` is the render language, added to the model by the Handlebars pass. Inside `{{#each}}` the context is the item, so reach it with `@root.lang` and the order's fields with `../`.

3. Render it through `Templates`. The `.mjml` extension picks `MjmlRenderer`; the third argument is the language for `__` and `lang`.

```ts sample
import '@spinajs/templates-handlebars';
import '@spinajs/templates-mjml';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

export interface ConfirmedOrder {
  orderNo: string;
  customer: { firstName: string; language: string };
  items: { name: string; qty: number; price: number }[];
  total: number;
  currencyCode: string;
  discountCode?: string;
  trackingUrl: string;
}

export async function orderConfirmationHtml(order: ConfirmedOrder): Promise<string> {
  const templates = await DI.resolve(Templates);

  return await templates.render('./templates/mail/order-confirmed.mjml', order, order.customer.language);
}
```

4. Preview it before you send anything. `renderToFile()` creates missing folders and writes the HTML; open the file in a browser and narrow the window to see the columns stack.

```ts sample
import '@spinajs/templates-handlebars';
import '@spinajs/templates-mjml';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

export async function previewOrderConfirmation(language: string): Promise<string> {
  const templates = await DI.resolve(Templates);
  const target = `./.tmp/mail-preview/order-confirmed.${language}.html`;

  await templates.renderToFile(
    './templates/mail/order-confirmed.mjml',
    {
      orderNo: 'A-1001',
      customer: { firstName: 'Anna' },
      items: [
        { name: 'Ceramic mug', qty: 2, price: 12.5 },
        { name: 'Coffee beans 1 kg', qty: 1, price: 24 },
      ],
      total: 49,
      currencyCode: 'EUR',
      discountCode: 'SPRING',
      trackingUrl: 'https://track.example.com/A-1001',
    },
    target,
    language,
  );

  return target;
}
```

5. Send it. `@spinajs/email` registers `MjmlRenderer` itself, and the SMTP transport renders `template` through `Templates`, so the same file works as a mail body. The file is looked up on the `email.templateFs` filesystem; the full setup is in [Send a templated email with attachments](../../email/recipes/01-send-a-templated-email.md).

```ts sample
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';

export async function sendOrderConfirmation(to: string, order: { orderNo: string; customer: { language: string } }): Promise<void> {
  const emails = await DI.resolve(EmailService);

  await emails.send({
    connection: 'main',
    to: [to],
    subject: `Order ${order.orderNo} confirmed`,
    template: 'order-confirmed.mjml',
    model: order,
    lang: order.customer.language,
    tag: 'orders',
  });
}
```

## How it works

`Templates.render()` hands the `.mjml` file to `MjmlRenderer`, which first runs it through the `'handlebars'` renderer with your model and language. The result is plain MJML with the data filled in; `mjml2html()` turns it into table-based HTML with inlined styles and media queries, using the `templates.mjml` options. Validation errors are logged as `warn` (`MJML error: ...`) or, with `'strict'`, reject the render. The full flow is in [Rendering MJML templates](../01-rendering-mjml-templates.md#how-it-works).

## Variations

- **Gate every template in CI.** Render each `.mjml` file with a fixture model under `validationLevel: 'strict'`; any MJML error rejects the call:

```ts sample
import '@spinajs/templates-handlebars';
import '@spinajs/templates-mjml';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

export async function checkMailTemplates(dir: string, fixtures: Record<string, unknown>): Promise<string[]> {
  const templates = await DI.resolve(Templates);
  const failures: string[] = [];

  for (const file of await readdir(dir)) {
    if (!file.endsWith('.mjml')) continue;
    try {
      await templates.render(join(dir, file), fixtures[file] ?? {}, 'en');
    } catch (err) {
      failures.push(`${file}: ${(err as Error).message}`);
    }
  }

  return failures;
}
```

- **Smaller HTML.** `templates.mjml.minify: true` shrinks the output, which helps against Gmail clipping long mails. MJML 4.18 still minifies but prints a deprecation notice to the console on every render.
- **Your own web font.** Add it to `templates.mjml.fonts` (`{ Inter: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;600' }`) and name it in `font-family`; MJML imports it only in mails that use it.
- **A different stacking width.** Put `<mj-breakpoint width="600px" />` in `mj-head`.
- **Values every mail needs** (brand name, support URL) without passing them each time: set `email.connections[].templates.defaults` for SMTP sends, or extend the Handlebars renderer as in [Change or replace a shipped engine](../../templates/recipes/04-change-a-shipped-engine.md).

## Pitfalls

- **`{{ }}` escapes HTML.** A value that must produce markup needs `{{{ }}}`; use it only for markup you built, never for user input.
- **Amounts use `en-US` unless told otherwise.** `currency` and `formatNumber` take the locale as an argument; pass `lang` (or `@root.lang` inside a block). Date helpers use luxon's default locale; see [Built-in helpers](../../templates-handlebars/02-built-in-helpers.md#important-behaviour).
- **The first pass is always Handlebars.** `MjmlRenderer` asks for the `'handlebars'` renderer by name; Pug syntax in a `.mjml` file is not run, even with `@spinajs/templates-pug` installed.
- **`'soft'` hides mistakes.** A misplaced tag such as `mj-text` directly in `mj-section` still renders, only logged. Keep `'strict'` wherever someone reads the result.

## See also

- [Rendering MJML templates](../01-rendering-mjml-templates.md)
- [Built-in helpers](../../templates-handlebars/02-built-in-helpers.md)
- [Share a layout across MJML mails](02-share-a-layout.md)
- [Send a templated email with attachments](../../email/recipes/01-send-a-templated-email.md)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
