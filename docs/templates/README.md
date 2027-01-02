# `@spinajs/templates`

The template rendering service of SpinaJS. `Templates` picks a renderer by file extension or by renderer type, renders a model to a string or a file, and times every render. Renderers are plugins: each engine package registers a `TemplateRenderer` subclass.

## Install

```sh
npm install @spinajs/templates @spinajs/templates-handlebars
```

The sample below renders with `@spinajs/templates-handlebars`.

## Features

### Rendering

| Feature | What it does |
| --- | --- |
| [Rendering templates](01-rendering-templates.md) | Render a model by file extension or by renderer type, to a string or a file |
| [Template sources](02-template-sources.md) | Read templates from local disk, or from an `@spinajs/fs` provider with `fs://` paths |
| [Compiled-template cache](03-compiled-template-cache.md) | Compile a template once, again when its source changes, or on every render |
| [Render progress](04-render-progress.md) | Show the phase and percent of a slow render; the PDF and image renderers report them |
| [Secret redaction](05-secret-redaction.md) | Keep tokens out of render errors and perf spans; less cover for PDF and image output |
| [CLI command and helpers](09-cli-command-and-helpers.md) | Render from the terminal, once the CLI imports an engine; write your own render command |

### Extending

| Feature | What it does |
| --- | --- |
| [Custom renderers](06-custom-renderers.md) | Write a `TemplateRenderer` subclass to add an engine or an output format |
| [Tabular renderers](10-tabular-renderers.md) | Write a `TabularRenderer` subclass to stream rows as a table, one per media type |
| [Compiled template renderer](07-compiled-template-renderer.md) | Write an engine that compiles files to functions; cache and language come from the base |
| [Replacing the `Templates` service](08-replacing-the-templates-service.md) | Write a `Templates` subclass to change how a renderer is chosen or to wrap each render |
| [Recipes](recipes/README.md) | Step-by-step guides, from rendering with any engine to storage and background jobs |

## Quick start

```ts sample
import '@spinajs/templates-handlebars';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';

async function main() {
  const templates = await DI.resolve(Templates);

  // the `.handlebars` extension selects HandlebarsRenderer
  const html = await templates.render('./views/mail/welcome.handlebars', { name: 'Alice' }, 'en');
  console.log(html);
}

void main();
```

## Not in this package

It ships no renderer. Install at least one engine package, eg. `@spinajs/templates-handlebars` or `@spinajs/templates-pug`, or [write your own](06-custom-renderers.md).

## Related packages

- [`@spinajs/di`](../di/README.md): renderers are collected as a list of `TemplateRenderer` registrations.
- [`@spinajs/fs`](../fs/README.md): `fs://` template URIs and the change tokens of the cache.
- [`@spinajs/intl`](../intl/README.md): `Templates` initializes `Intl`; compiled engines resolve the render language through it.
- [`@spinajs/log`](../log/README.md): `template.render` and `template.compile` perf spans.
- [`@spinajs/cli`](../cli/README.md): runs the `template-render` command.
- Renderers: [`@spinajs/templates-handlebars`](../templates-handlebars/README.md), [`@spinajs/templates-pug`](../templates-pug/README.md), [`@spinajs/templates-mjml`](../template-mjml/README.md), [`@spinajs/templates-csv`](../templates-csv/README.md), [`@spinajs/templates-xlsx`](../templates-xlsx/README.md), [`@spinajs/templates-pdf`](../templates-pdf/README.md), [`@spinajs/templates-image`](../templates-image/README.md), and their base [`@spinajs/templates-puppeteer`](../templates-puppeteer/README.md).
- [`@spinajs/email`](../email/README.md): renders e-mail bodies through `Templates`.
- [`@spinajs/http`](../http/README.md): renders HTML responses through `Templates`.
- [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/README.md): renders PDFs in a queue worker.
