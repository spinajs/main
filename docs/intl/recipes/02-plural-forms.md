# Show counts with the right plural form

"1 messages" and "5 wiadomość" are bugs users notice. `__n(phrase, count)` picks the form for `count` from the CLDR plural rules of the language, so Polish gets `1 wiadomość`, `3 wiadomości` and `5 wiadomości` without a single `if` in your code.

## When to use

- A phrase contains a number of things: unread messages, items in a cart, days left.
- A language has more than two forms (Polish, Czech, Russian, Arabic).
- Zero, or a range of counts, needs its own wording ("No new messages").

## What you need

- Packages: `@spinajs/intl` (plus the setup from [Translate your app into several languages](01-translate-your-app.md))
- The plural categories of each language you support. `en` and `de` use `one` and `other`; `pl` uses `one`, `few`, `many` and `other`. See [Categories per locale](../02-plural-forms.md#categories-per-locale).

## Steps

1. Write the plural phrase as an object keyed by plural category, in every locale file. The key must contain a `%` placeholder, or `__n()` treats it as a plain phrase.

   `locales/pl.json`:

```json
{
  "%d new messages": {
    "one": "%d nowa wiadomość",
    "few": "%d nowe wiadomości",
    "many": "%d nowych wiadomości",
    "other": "%d nowej wiadomości"
  }
}
```

   `locales/en.json`, where `other` starts with an interval for zero:

```json
{
  "%d new messages": {
    "one": "%d new message",
    "other": "[0] No new messages|%d new messages"
  }
}
```

2. Call `__n()` with the count. Pin the language with `{ phrase, locale }` as for `__()`.
3. Accept only the languages listed in `intl.locales` (see [Pitfalls](#pitfalls)).

```ts sample
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Intl, defaultLanguage } from '@spinajs/intl';

async function unreadBadge(count: number, language: string): Promise<string> {
  const intl = await DI.resolve(Intl);
  const supported = DI.get(Configuration)!.get<string[]>('intl.locales');
  const locale = supported.includes(language) ? language : defaultLanguage();

  return intl.__n({ phrase: '%d new messages', locale }, count);
}

async function main() {
  for (const count of [0, 1, 3, 5, 22]) {
    console.log(await unreadBadge(count, 'pl'), '|', await unreadBadge(count, 'en'));
  }
  // 0 nowych wiadomości  | No new messages
  // 1 nowa wiadomość     | 1 new message
  // 3 nowe wiadomości    | 3 new messages
  // 5 nowych wiadomości  | 5 new messages
  // 22 nowe wiadomości   | 22 new messages
}

main();
```

## How it works

1. `__n()` finds the phrase table like `__()` does and asks `make-plural` for the category of `count` in that locale. A region locale (`pl-PL`) uses its language rule (`pl`).
2. When the phrase object has that category (other than `other`), it formats it with `count`.
3. Otherwise it reads `other`. `other` may hold segments separated by `|`, each with an optional interval prefix: `[0]`, `[2,4]`, `]0,3[`, `[20,]`. The first segment whose interval contains `count` wins; when none matches, the last segment is used as written.
4. A form without a placeholder is returned as written, so `[0] No new messages` needs no `%d`.

See [Plural forms](../02-plural-forms.md) for the full rules and the interval table.

## Variations

- **Ranges in one string.** Leave out the categories and put every range into `other`; with no `one` key, a count of 1 also reaches the intervals:

  ```json
  {
    "%d items in your cart": {
      "other": "[0] Your cart is empty|[1] %d item in your cart|[2,9] %d items in your cart|%d items in your cart, shipping is free"
    }
  }
  ```
- **Bind the count translator to a language.** `__translateNumber(lang)` returns a `(phrase, count) => string` for one language; pass it to a template or a formatter. See [Translate in the language of the current request](03-translate-per-request.md).
- **Without a resolved instance.** The global `__n('%d new messages', count)` forwards to the resolved `Intl` and uses `CurrentLocale` (from `intl.defaultLocale`).

## Pitfalls

- **A locale with no table answers in `CurrentLocale`.** `__n({ phrase, locale: 'de' }, 3)` with no `de` table uses the phrase and the plural rule of `CurrentLocale`. Check the language against `intl.locales` first, as the sample does, to choose another one.
- **A phrase without `%` is never plural.** `__n('new messages', 3)` is `__('new messages', 3)`: the whole object, or the key with ` 3` appended.
- **Missing categories.** A Polish phrase with only `one` and `other` gives `other` for 3. Write every category the language has.
- **Intervals apply only after the categories.** In Polish, 0 is `many`: a `[0]` segment in `other` is reached only when the object has no `many` key. Handle zero with a separate phrase when the language has a category for it.
- **An interval segment last.** When no interval matches, the last segment is returned with its prefix, such as `[2,] 1.5 files`. End `other` with a segment without a prefix.
- **`count` is the only argument.** `__n()` takes no other format arguments; build phrases with two values with `__()` and pick the form yourself.

## See also

- [Plural forms](../02-plural-forms.md)
- [Translating text](../01-translating-text.md)
- [Translate your app into several languages](01-translate-your-app.md)
- [Find and handle missing translations](05-handle-missing-translations.md)
