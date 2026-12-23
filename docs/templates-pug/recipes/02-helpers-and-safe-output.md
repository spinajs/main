# Give templates helpers and print user content safely

Every pug template already gets the translation helpers `__` and `__n`. Add your own helpers, such as a money formatter for the render language, by overriding `buildContext()` once, and choose per expression whether pug escapes the output or prints it as HTML.

## When to use

- Templates format the same values the same way: prices, dates, multi-line text.
- A page shows text that users typed: names, comments, support messages.
- A translation or a helper returns markup that must reach the page unescaped.

## What you need

- Packages: `@spinajs/templates`, `@spinajs/templates-pug`, `@spinajs/di`.
- Locale files for `@spinajs/intl`. See [Translate your app](../../intl/recipes/01-translate-your-app.md).
- A module imported at startup, before anything resolves `Templates`, that swaps the renderer. See [Customizing `PugRenderer`](../03-customizing-pug-renderer.md).

## Steps

1. Subclass `PugRenderer` and override `buildContext()`. Keep `super.buildContext()`: it holds the model and the translation helpers. The `language` argument is the render language, so helpers can format for it.
2. Decorate the subclass with `@Injectable(TemplateRenderer)` and call `DI.unregister(PugRenderer)`, both before the first `DI.resolve(Templates)`.
3. Render as usual. The caller passes only data; the helpers are there in every `.pug` template.

```ts sample
import '@spinajs/templates-pug';
import { DI, Injectable } from '@spinajs/di';
import { TemplateRenderer, Templates } from '@spinajs/templates';
import { PugRenderer } from '@spinajs/templates-pug';

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

@Injectable(TemplateRenderer)
class AppPugRenderer extends PugRenderer {
  protected buildContext(model: unknown, language: string): Record<string, unknown> {
    return {
      ...super.buildContext(model, language),
      money: (amount: number, currency: string) => new Intl.NumberFormat(language, { style: 'currency', currency }).format(amount),
      // returns markup for `!=`, so the user's text is escaped before the <br> tags go in
      multiline: (text: string) => escapeHtml(text).replace(/\r?\n/g, '<br>'),
    };
  }
}

DI.unregister(PugRenderer);

interface ITicket {
  number: string;
  messageCount: number;
  customerMessage: string;
  refund: number;
  currency: string;
  url: string;
}

async function renderTicketReply(ticket: ITicket, language: string): Promise<string> {
  const templates = await DI.resolve(Templates);

  return await templates.render('./views/support/ticket-reply.pug', { ticket }, language);
}

void renderTicketReply(
  {
    number: 'T-311',
    messageCount: 3,
    customerMessage: 'The mug arrived broken.\n<b>Please</b> send a new one.',
    refund: 12.5,
    currency: 'EUR',
    url: '/support/tickets/T-311',
  },
  'pl',
);
```

4. In the template, pick the output form per expression. `=` and `#{}` escape; `!=` and `!{}` print as they are.

```pug
//- views/support/ticket-reply.pug
h1= __('Reply to ticket %s', ticket.number)
p= __n('%d messages', ticket.messageCount)

//- multiline() escaped the text itself, so its <br> tags may go out raw
blockquote!= multiline(ticket.customerMessage)

p= __('Refund: %s', money(ticket.refund, ticket.currency))
a(href=ticket.url)= __('Open the ticket')

//- markup from your own locale file, no user data in it
small!= __('legal.footer')
```

The customer's `<b>Please</b>` reaches the page as `&lt;b&gt;Please&lt;/b&gt;`, and the line break as `<br>`.

| Pug syntax | Output |
| --- | --- |
| `p= value` | element text, HTML-escaped |
| `p #{value}` | interpolated into text, HTML-escaped |
| `p!= value` | element text, as is |
| `p !{value}` | interpolated into text, as is |
| `a(href=value)` | attribute value, escaped |
| `a(href!=value)` | attribute value, as is |
| `a&attributes(values)` | attribute names and values, as is |

## How it works

- `CompiledTemplateRenderer.render()` calls `buildContext(model, language)` on every render and passes the result to the compiled pug function as its locals. The compiled function is cached; the locals are not. See [Rendering pug templates](../01-rendering-pug-templates.md#how-it-works).
- `PugRenderer.buildContext()` merges the model into a new object with `__`, `__n`, `__l` and `__h` bound to the render language. See [Translation helpers](../02-translation-helpers.md).
- The render language is the `language` argument, else the language of the async context (set per request by `@spinajs/intl-http`), else `intl.defaultLocale`. So `money()` formats `12.5` as `12,50 €` for `pl` and `€12.50` for `en`.
- Pug escapes `&`, `<`, `>` and `"` in `=`, `#{}` and attribute values. Everything else is your template's markup.

## Variations

- **Compile-time filters.** `templates.pug.filters` adds `:name` filters that run when the template compiles, not on each render. See [Rendering pug templates](../01-rendering-pug-templates.md#configuration).
- **Per-template helpers.** A helper that one template needs can travel in the model: `render(path, { ticket, initials: (name: string) => name.slice(0, 1) })`.
- **Brand values in every template.** The same override can add constants and config values; see the brand example in [Customizing `PugRenderer`](../03-customizing-pug-renderer.md#pugrenderer-add-brand-helpers-to-every-template).
- **Plural forms per language.** `__n` picks the form from the locale file. See [Plural forms](../../intl/recipes/02-plural-forms.md).

## Pitfalls

- **Arguments of `__` are not escaped.** `__('Hello %s', name)` puts `name` into the phrase with `util.format`. Print it with `=`; with `!=` the user's text goes out raw.
- **Escaping does not check URLs.** `a(href=link)` escapes quotes but keeps `javascript:...`. Check user-supplied links before they reach the model.
- **`&attributes()` prints names and values as they are.** Do not pass it data from outside; name the attributes one by one: `a(title=user.title)`.
- **Values inside `script` or `style`.** HTML escaping does not make a value safe in JavaScript or CSS. Put it in an attribute, `div(data-user=user.name)`, and read it from the script.
- **Dropping `super.buildContext()`.** Templates then lose the model and the translation helpers.
- **Name clashes.** Helpers set after the spread overwrite model keys with the same name, and `__`, `__n`, `__l`, `__h` always overwrite model keys.
- **Per-render values in `compile()`.** The compiled template is shared by every render and language. Language-dependent helpers belong in `buildContext()`.
- **A class instance as the model.** The base merges the model with lodash `merge`, so its getters and methods are lost. Pass `{ ticket }`, not `ticket`.

## See also

- [Translation helpers](../02-translation-helpers.md)
- [Customizing `PugRenderer`](../03-customizing-pug-renderer.md)
- [Build pug pages from one layout and shared partials](01-layout-and-partials.md)
- [Change or replace a shipped engine](../../templates/recipes/04-change-a-shipped-engine.md)
