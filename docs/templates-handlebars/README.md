# `@spinajs/templates-handlebars`

The Handlebars engine for `@spinajs/templates`. Importing the package registers `HandlebarsRenderer`, which renders `.handlebars` files through the `Templates` service and adds 95 helpers: translation, comparison, text, math and date.

## Install

```sh
npm install @spinajs/templates-handlebars
```

It brings `@spinajs/templates` (the `Templates` facade and the cache), `@spinajs/intl` (translation helpers and the render language) and `@spinajs/configuration`.

## Features

| Feature | What it does |
| --- | --- |
| [Rendering templates](01-rendering-templates.md) | Render `.handlebars` files from disk or an `@spinajs/fs` provider; set compile options |
| [Built-in helpers](02-built-in-helpers.md) | Look up the arguments, output and edge cases of the 95 built-in helpers |
| [Custom helpers and partials](03-custom-helpers-and-partials.md) | Add your own helpers and partials in code, or replace a built-in helper |
| [Extending the renderer](04-customizing-the-renderer.md) | Write a subclass to add values to templates, change compilation or serve `.hbs` files |
| [Recipes](recipes/README.md) | Step-by-step guides: your own helpers, a shared mail layout, escaping user input |

## Quick start

Import the package once, then render through `Templates`. The engine is chosen by the `.handlebars` extension.

```ts sample
import '@spinajs/log';
import '@spinajs/templates-handlebars';
import { join } from 'path';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Templates } from '@spinajs/templates';

// templates/welcome.handlebars:
//   <h1>{{__ "Welcome"}}, {{capitalize user.name}}!</h1>
//   <p>{{__n "%d unread messages" unread}}</p>
class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      system: { dirs: { locales: [join(process.cwd(), 'locales')] } },
      intl: { defaultLocale: 'en', locales: ['en', 'pl'] },
    };
  }
}

async function main() {
  DI.register(AppConfiguration).as(Configuration);
  await DI.resolve(Configuration);

  const templates = await DI.resolve(Templates);
  const html = await templates.render(join(process.cwd(), 'templates', 'welcome.handlebars'), { user: { name: 'anna' }, unread: 3 }, 'pl');

  console.log(html);
}

void main();
```

## Not in this package

It does not register partials and does not load helpers or partials from files. It does not localize dates and numbers to the render language on its own; see [Built-in helpers](02-built-in-helpers.md#important-behaviour).

## Extension points at a glance

| Extension point | Mechanism | Page |
| --- | --- | --- |
| The Handlebars engine itself | `HandlebarsRenderer`, a singleton registered under `TemplateRenderer`; subclass it, `DI.unregister` the default, register yours | [Extending the renderer](04-customizing-the-renderer.md#services-and-extension-points) |
| Template context | Override `buildContext(model, language)` | [Extending the renderer](04-customizing-the-renderer.md#buildcontext-add-globals-to-every-template) |
| Compilation and runtime options | Override `compile(template)`; wrap the delegate to pass `RuntimeOptions` | [Extending the renderer](04-customizing-the-renderer.md#compile-pre-process-sources-or-pass-runtime-options) |
| File extension and engine type | Override `Extension` and `Type` | [Extending the renderer](04-customizing-the-renderer.md#type-and-extension-serve-hbs-files) |
| Helpers and partials | `Handlebars.registerHelper()` / `registerPartial()` on the default `handlebars` environment | [Custom helpers and partials](03-custom-helpers-and-partials.md) |
| Compile options | `templates.handlebars` config key | [Rendering templates](01-rendering-templates.md#configuration) |

## Related packages

- [`@spinajs/templates`](../templates/README.md): the `Templates` facade, the `TemplateRenderer` and `CompiledTemplateRenderer` bases, and the `templates.cache.mode` cache this renderer uses.
- [`@spinajs/intl`](../intl/README.md): `__`, `__n`, `__l`, `__h` call its `__translate*` functions; the render language comes from [`guessLanguage()`](../intl/04-request-language.md).
- [`@spinajs/fs`](../fs/README.md): reads `fs://provider/path.handlebars` template sources.
- [`@spinajs/email`](../email/README.md): renders email bodies through `Templates`, so `.handlebars` mail templates use this engine.
- [`@spinajs/templates-mjml`](../template-mjml/README.md): `MjmlRenderer` runs every `.mjml` file through this engine (`Templates.compile(..., 'handlebars', ...)`) before converting MJML to HTML.
- [`@spinajs/queue-templates-pdf`](../queue-templates-pdf/06-custom-worker-entry.md): a render worker imports this package to compile Handlebars before printing a PDF.
- [`@spinajs/di`](../di/06-multiple-implementations.md): `TemplateRenderer` is a multi-implementation list; every engine package adds one element.
