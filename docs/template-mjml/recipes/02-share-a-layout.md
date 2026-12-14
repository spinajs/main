# Share a layout across MJML mails

Give every mail the same head, logo and footer from one place. Static brand parts go in files pulled in with MJML's `mj-include`; the layout that needs data becomes a Handlebars partial block, so each mail holds only its own content.

## When to use

- Several mails (welcome, password reset, invoice) share a brand look, and a change to the footer must reach all of them.
- The shared part needs data: an unsubscribe link, the recipient's name, a translated line.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/templates-handlebars`, `@spinajs/templates-mjml`, and `handlebars` itself to register the partial.
- A startup module that registers partials before the first render.
- A first mail that renders, as in [Build a responsive email from an MJML template and data](01-build-a-responsive-email.md).

## Steps

1. Put the static brand parts in their own files. An included file that is a whole `<mjml>` document adds its `mj-head` children to the mail's head; a bare fragment is inserted where the `mj-include` stands. `templates/mail/brand/head.mjml`:

```xml
<mjml>
  <mj-head>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" color="#1f2933" />
    </mj-attributes>
    <mj-style>.footer a { color: #6b7280; }</mj-style>
  </mj-head>
</mjml>
```

`templates/mail/brand/header.mjml`:

```xml
<mj-section padding="24px 0">
  <mj-column>
    <mj-image src="https://static.acme.com/mail/logo.png" alt="Acme" width="120px" />
  </mj-column>
</mj-section>
```

2. Write the layout as a Handlebars partial. `{{> @partial-block}}` marks where each mail's content goes; the footer uses the mail's model. `templates/mail/layouts/main.mjml`:

```xml
<mjml>
  <mj-head>
    <mj-include path="./brand/head.mjml" />
    <mj-preview>{{preheader}}</mj-preview>
  </mj-head>
  <mj-body background-color="#f3f4f6">
    <mj-include path="./brand/header.mjml" />
    <mj-wrapper background-color="#ffffff">
      {{> @partial-block}}
    </mj-wrapper>
    <mj-section css-class="footer">
      <mj-column>
        <mj-text font-size="12px" color="#6b7280">
          {{brand.name}}, <a href="{{brand.supportUrl}}">Help</a>, <a href="{{unsubscribeUrl}}">Unsubscribe</a>
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>
```

3. Register every layout file as a partial named after the file, once at startup, before anything renders a mail.

```ts sample
import '@spinajs/templates-handlebars';
import '@spinajs/templates-mjml';
import Handlebars from 'handlebars';
import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

export async function registerMailLayouts(dir = './templates/mail/layouts'): Promise<void> {
  for (const file of await readdir(dir)) {
    if (extname(file) !== '.mjml') continue;
    Handlebars.registerPartial(basename(file, '.mjml'), await readFile(join(dir, file), 'utf-8'));
  }
}
```

4. Write each mail as a block around the layout. Hash arguments such as `preheader` join the model for the layout; a subexpression can translate them. `templates/mail/welcome.mjml`:

```xml
{{#> main preheader=(__ "Your account is ready")}}
<mj-section>
  <mj-column>
    <mj-text font-size="20px">Welcome, {{firstName}}!</mj-text>
    <mj-button href="{{activationUrl}}">Activate account</mj-button>
  </mj-column>
</mj-section>
{{/main}}
```

5. Point relative includes at one folder. The layout's text is copied into each mail before MJML runs, so `./brand/head.mjml` resolves from the mail being rendered, not from `layouts/`. Setting `templates.mjml.filePath` makes every include resolve from the same base, wherever a mail lives:

```ts sample
const config = {
  templates: {
    mjml: {
      filePath: './templates/mail',
    },
  },
};

export default config;
```

6. Render as usual.

```ts sample
import '@spinajs/templates-handlebars';
import '@spinajs/templates-mjml';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

export async function welcomeHtml(firstName: string, activationUrl: string, unsubscribeUrl: string, language: string): Promise<string> {
  const templates = await DI.resolve(Templates);

  return await templates.render(
    './templates/mail/welcome.mjml',
    {
      firstName,
      activationUrl,
      unsubscribeUrl,
      brand: { name: 'Acme', supportUrl: 'https://acme.com/help' },
    },
    language,
  );
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Mjml as MjmlRenderer
  participant Hbs as HandlebarsRenderer
  participant MJML as mjml2html
  App->>Mjml: render welcome.mjml
  Mjml->>Hbs: Handlebars pass with model and language
  Hbs-->>Mjml: one MJML document, layout and data filled in
  Mjml->>MJML: compile with filePath as include base
  MJML-->>Mjml: head.mjml and header.mjml read from disk and merged
  Mjml-->>App: HTML
```

Handlebars sees only the mail file; `{{#> main}}` pulls in the registered partial and the block content, and every expression in both is filled from the model. MJML then reads `mj-include` files straight from disk. A relative include resolves against `templates.mjml.filePath` when set, otherwise against the folder of the rendered template. See [Rendering MJML templates](../01-rendering-mjml-templates.md#important-behaviour) and, for partials, [Custom helpers and partials](../../templates-handlebars/03-custom-helpers-and-partials.md).

## Variations

- **Brand values in every mail.** For SMTP sends, `email.connections[].templates.defaults` is merged under each mail's model, so `brand` need not be passed by callers; see [SMTP connection](../../email-smtp-transport/01-smtp-connection.md). Outside email, extend the Handlebars renderer's `buildContext()` as in [Change or replace a shipped engine](../../templates/recipes/04-change-a-shipped-engine.md).
- **Several layouts.** Add `layouts/plain.mjml` next to `main.mjml`; a mail picks one with `{{#> plain}}`.
- **Shared CSS file.** `<mj-include path="./brand/mail.css" type="css" />` adds the file as an `mj-style`; add `css-inline="inline"` to inline it.
- **Raw HTML block.** `<mj-include path="./brand/legal.html" type="html" />` inserts the file as `mj-raw`.

## Pitfalls

- **Data inside an included file is never filled in.** `mj-include` files are read after the Handlebars pass, so `{{unsubscribeUrl}}` there reaches the recipient literally. Keep data-bound parts in the layout partial.
- **A missing include does not fail a soft render.** MJML puts an `<!-- mj-include fails to read file ... -->` comment in the HTML and logs a warning. Use `validationLevel: 'strict'` to make it reject.
- **`filePath` must exist.** MJML throws `Specified filePath does not exist` on every render when the folder is missing; a relative value resolves from `process.cwd()`.
- **Templates on a remote filesystem.** The SMTP transport downloads a template from `email.templateFs` before rendering; a non-local provider hands over a downloaded copy, so set `filePath` to a local folder that holds the included files.
- **Partials are process-wide.** They live on the `handlebars` module, so two layouts with the same file name overwrite each other, and a partial registered on a second installed copy of `handlebars` is not seen by the renderer.

## See also

- [Rendering MJML templates](../01-rendering-mjml-templates.md)
- [Custom helpers and partials](../../templates-handlebars/03-custom-helpers-and-partials.md)
- [Build a responsive email from an MJML template and data](01-build-a-responsive-email.md)
- [Keep templates in storage and edit them without a restart](../../templates/recipes/02-templates-in-storage.md)
