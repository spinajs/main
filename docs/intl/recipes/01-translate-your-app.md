# Translate your app into several languages

Your app shows text to users who speak different languages. Keep the phrases in one JSON file per language, resolve the `Intl` service once at boot, and translate with `__()`: placeholders are filled, and a phrase with no translation comes back as written.

## When to use

- Emails, notifications, error messages or labels must appear in the user's language.
- You start a new app and want the phrase files and the boot order right from the first screen.
- A module ships its own phrases and should add them to the app's catalogue.

## What you need

- Packages: `@spinajs/intl`, `@spinajs/configuration`, `@spinajs/di`, `@spinajs/log`
- `@spinajs/log` imported once: the file sources log every file they find and throw without a logger. See [Install](../README.md#install).
- Config keys `system.dirs.locales` (directories to scan) and `intl.defaultLocale` (default `'en'`). See [Translation sources](../03-translation-sources.md#configuration).

## Steps

1. Write the phrases in the source language and use them as keys. Put one file per language, named after the locale, in a `locales` directory. An `en.json` is optional while the English phrases are the keys: a missing translation returns the key. `locales/pl.json`:

```json
{
  "Order %s shipped": "Zamówienie %s zostało wysłane",
  "Your order total is %d EUR": "Wartość zamówienia: %d EUR",
  "Reset your password": "Zresetuj hasło"
}
```

2. Add the directory to `system.dirs.locales`, pick the default language with `intl.defaultLocale` and list the languages you support in `intl.locales`.
3. Resolve `Intl` during boot with `await DI.resolve(Intl)`. It is an async service: its `resolve()` loads every phrase file before any code translates.
4. Inject `Intl` where you translate and pin the language on the phrase with `{ phrase, locale }`. Extra arguments fill the `util.format` placeholders (`%s`, `%d`, `%j`).

```ts sample
import '@spinajs/log';
import { join } from 'node:path';
import { Autoinject, DI, Injectable } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';

class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      system: { dirs: { locales: [join(process.cwd(), 'locales')] } },
      intl: { defaultLocale: 'en', locales: ['en', 'pl'] },
    };
  }
}

interface Customer {
  name: string;
  language: string;
}

@Injectable()
class OrderMailer {
  @Autoinject()
  protected Intl: Intl;

  public shippedSubject(customer: Customer, orderId: string): string {
    return this.Intl.__({ phrase: 'Order %s shipped', locale: customer.language }, orderId);
  }

  public totalLine(customer: Customer, total: number): string {
    return this.Intl.__({ phrase: 'Your order total is %d EUR', locale: customer.language }, total);
  }
}

async function main() {
  DI.register(AppConfiguration).as(Configuration);
  await DI.resolve(Intl);

  const mailer = await DI.resolve(OrderMailer);
  const anna = { name: 'Anna', language: 'pl' };
  const john = { name: 'John', language: 'en' };

  console.log(mailer.shippedSubject(anna, 'A-1042')); // "Zamówienie A-1042 zostało wysłane"
  console.log(mailer.shippedSubject(john, 'A-1043')); // "Order A-1043 shipped"
  console.log(mailer.totalLine(anna, 120)); // "Wartość zamówienia: 120 EUR"
}

main();
```

## How it works

- Importing `@spinajs/intl` in Node registers `SpineJsInternationalizationFromJson` under the `Intl` key and two translation sources: `JsonTranslationSource` and `JsTranslationSource`.
- `await DI.resolve(Intl)` sets `CurrentLocale` from `intl.defaultLocale`, runs every source once and merges the results into `intl.Locales`, keyed by locale (`{ pl: { 'Order %s shipped': '...' } }`).
- `__({ phrase, locale })` reads `Locales[locale]`. When that locale has no table at all, it uses the `CurrentLocale` table. When the table exists but lacks the phrase, it uses the `intl.defaultLocale` table, and returns the phrase itself, formatted, when that lacks it too.
- A plain string, `__('Order %s shipped', id)`, always uses `CurrentLocale`.

See [Translating text](../01-translating-text.md) for the full lookup rules and [Translation sources](../03-translation-sources.md) for how files are found and merged.

## Variations

- **Use the global `__()`.** Importing `@spinajs/intl` also puts `__`, `__n`, `__l` and `__h` on `global`; each forwards to the resolved `Intl`. The package declares no types for them, so declare them once in your app:

  ```ts
  import type { IPhraseWithOptions } from '@spinajs/intl';

  declare global {
    function __(text: string | IPhraseWithOptions, ...args: unknown[]): string;
    function __n(text: string | IPhraseWithOptions, count: number): string;
  }
  ```

- **Ship phrases with a module.** Give each module its own `locales` directory and add it to `system.dirs.locales`. Subdirectories are scanned too: `locales/billing/pl.json` feeds the `pl` table. The first file that defines a phrase wins, in the order of the directories; to change a phrase another module ships, see [Override a phrase of another directory](../03-translation-sources.md#override-a-phrase-of-another-directory).
- **Write phrases in JavaScript.** `pl.js` or `pl.cjs` in the same directories is loaded by `JsTranslationSource`; its default export is the table. Use it to build phrases in code or share fragments between files.
- **Wrap the table in the locale.** A file `{ "pl": { ... } }` is unwrapped, so one export format can serve several tools.
- **Build a language picker.** `intl.__h('language.name')` returns `[{ pl: 'Polski' }, { en: 'English' }]`, one object per loaded locale. `__l()` and `__h()` also follow nested keys (`errors.notFound`); `__()` reads flat keys only.

## Pitfalls

- **Setting `CurrentLocale` per request.** It lives on the singleton and is shared by every concurrent request. Pass the locale on the phrase, or read the request language as in [Translate in the language of the current request](03-translate-per-request.md).
- **A missing phrase shows the default language.** A `pl` table without the phrase gives the `intl.defaultLocale` translation, and the key only when that is missing too. Nothing is logged; to find the gaps, see [Find and handle missing translations](05-handle-missing-translations.md).
- **Translating before `Intl` resolves.** The globals and the `__translate*` helpers call `DI.get(Intl)`, which is empty until the first resolve: they throw a `TypeError`.
- **The name `Intl`.** The import shadows the ECMAScript `Intl` in that module. Import it under an alias when you also format numbers or dates: `import { Intl as Translator } from '@spinajs/intl'`.

## See also

- [Translating text](../01-translating-text.md)
- [Translation sources](../03-translation-sources.md)
- [Show counts with the right plural form](02-plural-forms.md)
- [Translate in the language of the current request](03-translate-per-request.md)
