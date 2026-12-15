# Escape user input and output trusted HTML

A mail or page mixes text users typed with markup your code builds. Keep every user value under double braces, build markup in helpers that escape their input and return a `SafeString`, and keep triple braces for HTML your own code produced. The result renders user text as text, wherever it lands.

## When to use

- A template shows names, comments, addresses or links that users entered.
- A translated phrase carries markup (`<b>`, `<a>`) around a user value.
- User text needs light formatting, such as line breaks, without opening the door to HTML.

## What you need

- Packages: `@spinajs/templates-handlebars`, `@spinajs/templates`, `@spinajs/intl`, `@spinajs/di`, and `handlebars` resolving to the same copy the renderer uses.
- Helpers registered at startup, as in [Add your own helpers and a shared mail layout](01-helpers-and-a-shared-layout.md).

## Steps

1. Know the three outputs:

| You write | Output |
| --- | --- |
| `{{value}}`, `{{helper value}}` | HTML-escaped: `&`, `<`, `>`, `"`, `'`, `` ` `` and `=` become entities |
| `{{helper value}}` where the helper returns `new Handlebars.SafeString(html)` | `html` as is |
| `{{{value}}}`, `{{{helper value}}}` | As is, never escaped |

Translations are helper results, so `{{__ "Hello %s" name}}` is escaped as a whole: the user's name is safe, and a `<b>` in the phrase file shows up as literal text.

2. Register helpers that build markup. Each escapes every input with `Handlebars.escapeExpression()` first, then adds its own tags and returns a `SafeString`, so the template uses plain double braces.

```ts sample
import Handlebars from 'handlebars';
import { __translate } from '@spinajs/intl';
import '@spinajs/templates-handlebars';

// {{multiline comment.text}}: user text with its line breaks kept
Handlebars.registerHelper('multiline', (text: unknown) =>
  new Handlebars.SafeString(Handlebars.escapeExpression(String(text ?? '')).replace(/\r?\n/g, '<br>')),
);

// {{htmlPhrase "Your order <b>%s</b> has shipped" order.number}}: markup from the phrase file, arguments escaped
Handlebars.registerHelper('htmlPhrase', (phrase: string, ...args: unknown[]) => {
  const options = args.pop() as Handlebars.HelperOptions;
  const safeArgs = args.map((arg) => Handlebars.escapeExpression(String(arg ?? '')));
  return new Handlebars.SafeString(__translate(options.data.root.lang)(phrase, ...safeArgs));
});

// href="{{safeUrl customer.website}}": escaping alone lets "javascript:" URLs through
Handlebars.registerHelper('safeUrl', (value: unknown) => {
  try {
    const url = new URL(String(value));
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : '#';
  } catch {
    return '#';
  }
});
```

3. Use them in the template. Quote every attribute value.

```handlebars
{{!-- templates/comment-notification.handlebars --}}
<p>{{__ "New comment from %s" comment.author}}</p>
<blockquote>{{multiline comment.text}}</blockquote>
<p><a href="{{safeUrl comment.website}}">{{comment.website}}</a></p>
<p>{{htmlPhrase "Your order <b>%s</b> has shipped" order.number}}</p>
{{{trackingHtml}}}
```

4. Render. `trackingHtml` is HTML that your code rendered from its own template, so it may go out under triple braces; every user value is still escaped by that template.

```ts sample
import { join } from 'path';
import { DI } from '@spinajs/di';
import { Templates } from '@spinajs/templates';
import '@spinajs/templates-handlebars';

async function renderCommentNotification() {
  const templates = await DI.resolve(Templates);
  const dir = join(process.cwd(), 'templates');

  const trackingHtml = await templates.render(join(dir, 'tracking.handlebars'), { carrier: 'DPD', parcel: '0012345' }, 'en');

  return await templates.render(
    join(dir, 'comment-notification.handlebars'),
    {
      comment: {
        author: 'Mallory <script>alert(1)</script>',
        text: 'Great shop!\nSee you soon.',
        website: 'javascript:alert(1)',
      },
      order: { number: 'A-1042' },
      trackingHtml,
    },
    'en',
  );
}

// <p>New comment from Mallory &lt;script&gt;alert(1)&lt;/script&gt;</p>
// <blockquote>Great shop!<br>See you soon.</blockquote>
// <p><a href="#">javascript:alert(1)</a></p>
// <p>Your order <b>A-1042</b> has shipped</p>
void renderCommentNotification().then((html) => console.log(html));
```

## How it works

- `{{ }}` passes every value through Handlebars' `escapeExpression()`, which skips values that have a `toHTML()` method. `SafeString` is such a value, so a helper decides what is trusted and the template does not.
- `{{{ }}}` skips the escape step for that one expression; `templates.handlebars.noEscape: true` skips it for every template the renderer compiles.
- The built-in `escapeHtml` helper returns a `SafeString` too, and `stripHtml` removes tags for plain-text output. See the [Text helpers](../02-built-in-helpers.md#text).
- `__` fills `util.format` placeholders (`%s`, `%d`) before Handlebars escapes the result; `htmlPhrase` escapes the arguments first and trusts only the phrase. See [Translating text](../../intl/01-translating-text.md).

## Variations

- **Plain-text bodies.** Escaping turns `O'Brien` into `O&#x27;Brien` in a `.txt` mail. Write `{{{name}}}` there, or serve `.txt` files with a renderer that compiles with `noEscape`, so HTML templates keep escaping:

```ts sample
import Handlebars from 'handlebars';
import { Injectable, Singleton } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import { TemplateRenderer } from '@spinajs/templates';
import { HandlebarsRenderer } from '@spinajs/templates-handlebars';

@Singleton()
@Injectable(TemplateRenderer)
export class PlainTextRenderer extends HandlebarsRenderer {
  public get Type() {
    return 'text';
  }

  public get Extension() {
    return '.txt';
  }

  protected async compile(template: string): Promise<HandlebarsTemplateDelegate<any>> {
    const content = await this.resolveContent(template);
    if (content.length === 0) {
      throw new IOFail(`Template file ${template} is empty`);
    }

    const options = { ...this.Options, noEscape: true };
    try {
      Handlebars.precompile(content, options);
    } catch (err) {
      throw new IOFail(`Cannot compile handlebars template from path ${template}: ${(err as Error).message}`, err);
    }

    return Handlebars.compile(content, options);
  }
}
```

A second engine with its own extension needs no `DI.unregister()`; it shares the helpers and keeps its own cache. See [`Type` and `Extension`: serve `.hbs` files](../04-customizing-the-renderer.md#type-and-extension-serve-hbs-files).

- **Rich user HTML** (a WYSIWYG field) must be sanitized before it reaches `{{{ }}}`. The package ships no HTML sanitizer; run one in your code, then pass the result.

## Pitfalls

- **`{{{__ "Hello <b>%s</b>" name}}}`** outputs the name unescaped. Use a helper such as `htmlPhrase` that escapes the arguments.
- **Escaping is not URL validation.** `href="{{url}}"` keeps `javascript:alert(1)` intact; check the scheme in a helper.
- **Unquoted attributes.** In `<a href={{url}}>` a space in the value starts a new attribute. Always quote.
- **Values inside `<script>` or `<style>`.** HTML escaping does not make a value safe in JavaScript or CSS. Put data in a quoted `data-*` attribute instead.
- **`noEscape: true` in `templates.handlebars`** turns escaping off for every `.handlebars` template, user input included. If a template must run under it, escape user values with `{{escapeHtml value}}`.
- **A helper that returns a `SafeString` of unescaped input** is the same hole as triple braces. Escape inside the helper, before adding tags.

## See also

- [Built-in helpers](../02-built-in-helpers.md#important-behaviour)
- [Custom helpers and partials](../03-custom-helpers-and-partials.md#important-behaviour)
- [Rendering templates](../01-rendering-templates.md#patterns-and-antipatterns)
- [Render a template to a string or a file](../../templates/recipes/01-render-a-template.md)
