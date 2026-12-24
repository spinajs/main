# Add your own helpers and a shared mail layout

Your templates repeat the same markup and the same small formatting rules. Register helpers and partials once at startup on the shared Handlebars environment, and every `.handlebars` template can call them: a helper that translates in the render language, a block helper that shows content by role, and a layout partial that wraps each mail body.

## When to use

- Several templates format the same value the same way (initials, a status label) and the 95 [built-in helpers](../02-built-in-helpers.md) lack it.
- Every mail must share one header and footer, and each template should hold only its own body.
- A helper must speak the language the template is rendered in.

## What you need

- Packages: `@spinajs/templates-handlebars`, `@spinajs/templates`, `@spinajs/intl`, `@spinajs/di`, and `handlebars` resolving to the same copy the renderer uses.
- Phrase files and `intl` configuration, as in [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md).
- Rendering through `Templates`: [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md).

## Steps

1. Register your helpers in a module the app imports at startup, next to `import '@spinajs/templates-handlebars'`. Handlebars passes its `HelperOptions` as the last argument; `options.data.root.lang` is the language passed to `Templates.render()`. `__translate(lang)` from `@spinajs/intl` is what the built-in `{{__ ...}}` calls.

```ts sample
import Handlebars from 'handlebars';
import { __translate } from '@spinajs/intl';
import '@spinajs/templates-handlebars';

// {{initials customer.name}} -> "AK"
Handlebars.registerHelper('initials', (name: unknown) =>
  String(name ?? '')
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .map((part) => part[0].toUpperCase())
    .join(''),
);

// {{orderStatus order.status}} -> "Opłacone" for lang "pl", from the phrase "order.status.paid"
Handlebars.registerHelper('orderStatus', (status: unknown, options: Handlebars.HelperOptions) =>
  __translate(options.data.root.lang)(`order.status.${String(status)}`),
);

// {{#hasRole user "support"}}...{{else}}...{{/hasRole}}
Handlebars.registerHelper('hasRole', function (this: unknown, user: { roles?: string[] }, role: string, options: Handlebars.HelperOptions) {
  return user?.roles?.includes(role) ? options.fn(this) : options.inverse(this);
});
```

2. Write the layout as a partial. `{{> @partial-block}}` is where the calling template's body goes; `title` arrives as a hash argument. The built-in helpers work inside partials, and `@root.lang` is the render language there too.

```handlebars
{{!-- templates/partials/mail-layout.handlebars --}}
<html lang="{{@root.lang}}">
  <body>
    <h1>{{title}}</h1>
    {{> @partial-block}}
    <footer>{{__ "Questions? Reply to this mail."}} &copy; {{now "yyyy"}}</footer>
  </body>
</html>
```

3. Write each mail as a body wrapped in the layout.

```handlebars
{{!-- templates/order-status.handlebars --}}
{{#> mail-layout title=(__ "Order %s" order.number)}}
  <p>{{__ "Hello %s" customer.name}} ({{initials customer.name}})</p>
  <p>{{__ "Status"}}: {{orderStatus order.status}}</p>
  {{#hasRole viewer "support"}}
    <p><a href="{{adminUrl}}">{{__ "Open in the admin panel"}}</a></p>
  {{/hasRole}}
{{/mail-layout}}
```

4. Register every file in `templates/partials` under its file name, then render. Partials are plain strings to Handlebars; the renderer does not load them for you.

```ts sample
import Handlebars from 'handlebars';
import { readdir, readFile } from 'fs/promises';
import { basename, extname, join } from 'path';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import '@spinajs/templates-handlebars';

async function registerPartials(dir: string) {
  for (const file of await readdir(dir)) {
    if (extname(file) !== '.handlebars') continue;
    Handlebars.registerPartial(basename(file, '.handlebars'), await readFile(join(dir, file), 'utf-8'));
  }
}

async function main() {
  await registerPartials(join(process.cwd(), 'templates', 'partials'));

  const templates = await DI.resolve(Templates);
  const html = await templates.render(
    join(process.cwd(), 'templates', 'order-status.handlebars'),
    {
      customer: { name: 'Anna Kowalska' },
      order: { number: 'A-1042', status: 'paid' },
      viewer: { roles: ['support'] },
      adminUrl: 'https://admin.example.com/orders/A-1042',
    },
    'pl',
  );

  console.log(html);
}

void main();
```

## How it works

- Helpers and partials live in the default `handlebars` module, one registry per process. `HandlebarsRenderer` compiles with that module, so a name registered anywhere is visible to every template it renders.
- Handlebars looks helpers and partials up when a compiled template runs, not when it compiles. A partial registered after a template was cached is still used, and re-registering a name replaces it for cached templates too.
- `HandlebarsRenderer.resolve()` registers the built-in helpers the first time DI builds the renderer, and overwrites any helper of the same name registered before it. New names, as above, are safe at any time before the first render that uses them.
- The template context is the model plus `lang`; see [Template context](../01-rendering-templates.md#template-context). Full rules: [Custom helpers and partials](../03-custom-helpers-and-partials.md).

## Variations

- **Replace a built-in**, eg. make `currency` follow the render language: register it after `await DI.resolve(Templates)`, or in a renderer subclass after `super.resolve()`. See [Make `currency` follow the render language](../03-custom-helpers-and-partials.md#make-currency-follow-the-render-language) and [`resolve`: register helpers that win over built-ins](../04-customizing-the-renderer.md#resolve-register-helpers-that-win-over-built-ins).
- **Helpers private to one renderer**: pass them as runtime `helpers` from a `compile()` override, so other code using `handlebars` does not see them. See [`compile`: pre-process sources or pass runtime options](../04-customizing-the-renderer.md#compile-pre-process-sources-or-pass-runtime-options).
- **Values every template needs** (brand name, support address) belong in the context, not in a helper: [Change or replace a shipped engine](../../templates/recipes/04-change-a-shipped-engine.md).
- **Catch misspelled helper names at compile time** with `templates.handlebars.knownHelpersOnly: true`. List every helper the templates call in `knownHelpers`, built-ins and yours; `if`, `each`, `unless`, `with`, `lookup` and `log` are known without listing. A template calling an unlisted helper fails with `IOFail` before it is cached.

```ts
// config/templates.ts
export default {
  templates: {
    handlebars: {
      knownHelpersOnly: true,
      knownHelpers: { __: true, now: true, initials: true, orderStatus: true, hasRole: true },
    },
  },
};
```

## Pitfalls

- **Two copies of `handlebars`.** Helpers registered on a copy the renderer does not use are invisible: `{{initials name}}` throws `Missing helper: "initials"` on render. Keep one `handlebars` version in the app's dependency tree.
- **A built-in name registered too early** is overwritten when the renderer resolves. Prefix app helpers (`app_money`) so no future built-in collides with them.
- **An optional last parameter receives `options`.** When a template omits it, Handlebars passes `HelperOptions` in its place; check for it before using the value.
- **A missing partial throws** `The partial mail-layout could not be found` on render, not at startup. Register partials before the first render.
- **Translating from a global locale.** Read the language from `options.data.root.lang`; a helper that uses `Intl.CurrentLocale` ignores the language passed to `Templates.render()`.
- **A phrase that the default language lacks too renders its key.** `{{orderStatus "refunded"}}` without any `order.status.refunded` phrase renders `order.status.refunded`; see [Find and handle missing translations](../../intl/recipes/05-handle-missing-translations.md).

## See also

- [Custom helpers and partials](../03-custom-helpers-and-partials.md)
- [Built-in helpers](../02-built-in-helpers.md)
- [Escape user input and output trusted HTML](02-escape-user-input.md)
- [Send a templated email with attachments](../../email/recipes/01-send-a-templated-email.md)
