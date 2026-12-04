# Load phrases from your own source

Your translators do not edit JSON files in the repository: they work in a spreadsheet, a translation service or a database. Write a `TranslationSource` that returns their phrases as tables, register it during boot, and `Intl` merges it with the locale files.

## When to use

- Phrases come from an export of a translation tool or spreadsheet.
- Some phrases must override the shipped locale files for one deployment or one customer.
- Phrases live in the database: for that case `@spinajs/intl-orm` ships a ready source, see [Variations](#variations).

## What you need

- Packages: `@spinajs/intl`, `@spinajs/di`, `@spinajs/log` (plus the setup from [Translate your app into several languages](01-translate-your-app.md))
- The registration must run before the first `DI.resolve(Intl)`: sources are read once, in `Intl.resolve()`.

## Steps

1. Extend `TranslationSource` and implement `load()`. Return `{ [locale]: { [phrase]: translation } }`; a value may also be a plural object (`{ one, few, many, other }`).
2. Read your settings through the injected `this.Configuration` and log through `this.Log` (named `intl`).
3. Return `{}` when the source is unavailable. A thrown error fails `Intl.resolve()` and every service that waits for it.
4. Decide the precedence. Between sources, the **first** value of a phrase wins. To override the locale files, put your source before them: unregister the file sources, register yours, then register them again.

```ts sample
import '@spinajs/log';
import { readFile } from 'node:fs/promises';
import { DI } from '@spinajs/di';
import { Intl, JsonTranslationSource, JsTranslationSource, TranslationSource } from '@spinajs/intl';

// Tab-separated export from the translators' spreadsheet, one row per phrase:
// locale<TAB>phrase<TAB>translation
// Config: { intl: { spreadsheet: { file: '/srv/app/translations/export.tsv' } } }
class SpreadsheetTranslationSource extends TranslationSource {
  public async load(): Promise<{}> {
    const file = this.Configuration.get<string>('intl.spreadsheet.file');
    if (!file) {
      return {};
    }

    let content: string;
    try {
      content = await readFile(file, 'utf-8');
    } catch (err) {
      this.Log.warn(`Cannot read translation export ${file}: ${(err as Error).message}`);
      return {};
    }

    const tables: Record<string, Record<string, string>> = {};
    for (const line of content.split(/\r?\n/)) {
      const [locale, phrase, translation] = line.split('\t');
      if (!locale || !phrase || !translation) {
        continue;
      }

      tables[locale] = tables[locale] ?? {};
      tables[locale][phrase] = translation;
    }

    return tables;
  }
}

// The spreadsheet goes first, so its phrases win over the shipped locale files.
DI.unregister(JsonTranslationSource);
DI.unregister(JsTranslationSource);
DI.register(SpreadsheetTranslationSource).as(TranslationSource);
DI.register(JsonTranslationSource).as(TranslationSource);
DI.register(JsTranslationSource).as(TranslationSource);

async function main() {
  const intl = await DI.resolve(Intl);
  console.log(intl.__({ phrase: 'Order %s shipped', locale: 'pl' }, 'A-1042'));
}

main();
```

## How it works

1. Importing `@spinajs/intl` in Node registers `JsonTranslationSource` and `JsTranslationSource` under the `TranslationSource` key.
2. `Intl.resolve()` resolves `Array.ofType(TranslationSource)`: every registered source, in registration order.
3. It awaits `load()` on each one and merges the result with `_.merge(result, Locales)`, so a phrase already loaded keeps its value. Plural objects merge per category: a later source can add a missing `many`.
4. A source registered after `Intl` has resolved is never read.

See [Translation sources](../03-translation-sources.md) for the merge rules and the file sources.

## Variations

- **Only add phrases.** When the locale files should win, skip the reordering and register the class with `@Injectable(TranslationSource)`, or `DI.register(SpreadsheetTranslationSource).as(TranslationSource)` alone. It then runs after the file sources.
- **Phrases in the database.** Import `@spinajs/intl-orm`: it registers `DbTranslationSource`, which loads the `intl_translations` table after the file sources. See [Database translation source](../../intl-orm/05-database-translation-source.md).
- **Filter a shipped source.** Subclass `JsonTranslationSource`, call `super.load()` and drop or rename tables, then swap the registrations:

  ```ts sample
  import { DI } from '@spinajs/di';
  import { JsonTranslationSource, TranslationSource } from '@spinajs/intl';

  // Keeps only the languages listed in intl.locales; other JSON files are ignored.
  class SupportedLocalesJsonSource extends JsonTranslationSource {
    public async load(): Promise<{}> {
      const all = (await super.load()) as Record<string, unknown>;
      const supported = this.Configuration.get<string[]>('intl.locales', ['en']);

      return Object.fromEntries(Object.entries(all).filter(([locale]) => supported.includes(locale)));
    }
  }

  DI.unregister(JsonTranslationSource);
  DI.register(SupportedLocalesJsonSource).as(TranslationSource);
  ```

- **Drop a source.** `DI.unregister(JsTranslationSource)` before `Intl` resolves stops `.js` and `.cjs` files from being read.
- **Pick up changes without a restart.** Sources run once. A subclass of `SpineJsInternationalizationFromJson` can run them again and swap `Locales`; see [Reload phrases without a restart](../05-custom-intl-service.md#reload-phrases-without-a-restart).

## Pitfalls

- **Registering after `Intl` resolved.** `await DI.resolve(Intl)` and then `DI.register(...)` adds a source nobody reads. Register in the module that boots the app, before anything resolves `Intl`.
- **Expecting a later source to override.** `DI.register(MySource).as(TranslationSource)` appends: your phrases only fill gaps. Reorder as in the steps.
- **Throwing from `load()`.** One failing backend stops the boot. Catch, log and return `{}`.
- **Locale names that do not match.** Your source and the files must use the same locale codes; `pl` and `pl-PL` are two tables.

## See also

- [Translation sources](../03-translation-sources.md)
- [Custom `Intl` service](../05-custom-intl-service.md)
- [Database translation source](../../intl-orm/05-database-translation-source.md)
- [Find and handle missing translations](05-handle-missing-translations.md)
