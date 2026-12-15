# Let editors change UI phrases in the database

Marketing wants to change the German "cart is empty" message without a release. Keep such phrases in the `intl_translations` table: `@spinajs/intl-orm` ships `DbTranslationSource`, which loads them into the `@spinajs/intl` catalogue at startup, so `__()` returns them like phrases from locale files. An admin action edits a row and updates the running catalogue.

## When to use

- Editors or support staff change UI texts, mail subjects or error messages through an admin panel.
- A deployment needs its own wording for a few phrases, without its own locale files.

This recipe is about phrases passed to `__()`. Text stored in your own model columns is [Store a model's text in several languages](01-store-model-text-in-several-languages.md).

## What you need

- Packages: `@spinajs/intl-orm`, `@spinajs/intl`, `@spinajs/orm` and a driver
- The package migration applied: see [Store a model's text in several languages](01-store-model-text-in-several-languages.md#steps), step 2
- The phrase setup of `@spinajs/intl`: see [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md)

## Steps

1. Import `@spinajs/intl-orm` and resolve `Orm` before `Intl`. The import registers `DbTranslationSource` in the `TranslationSource` list; `Intl` runs every source once, while it resolves, and this one queries the `default` connection.

   ```ts sample
   import '@spinajs/orm-sqlite';
   import '@spinajs/intl-orm';
   import { DI } from '@spinajs/di';
   import { Intl } from '@spinajs/intl';
   import { Orm } from '@spinajs/orm';

   export async function start(): Promise<void> {
     await DI.resolve(Orm);
     const intl = await DI.resolve(Intl);

     // 'Ihr Warenkorb ist leer.' once the row below exists
     console.log(intl.__({ phrase: 'cart.empty', locale: 'de_DE' }));
   }
   ```

2. Seed the phrases the app ships with in a migration's `data()`. `InsertOrIgnore` skips a phrase that already has a row, so a rerun never overwrites an editor's change.

   ```ts sample
   import { InsertBehaviour, Migration, OrmDriver, OrmMigration } from '@spinajs/orm';
   import { IntlTranslation } from '@spinajs/intl-orm';

   @Migration('default')
   export class SeedCartPhrases_2026_12_13_10_00_00 extends OrmMigration {
     public async up(_connection: OrmDriver): Promise<void> {}

     public async down(_connection: OrmDriver): Promise<void> {}

     public async data(): Promise<void> {
       const phrases = [
         { Key: 'cart.empty', Lang: 'en_GB', Value: 'Your cart is empty.' },
         { Key: 'cart.empty', Lang: 'de_DE', Value: 'Ihr Warenkorb ist leer.' },
         { Key: 'cart.items', Lang: 'en_GB', Value: '%d items in your cart' },
         { Key: 'cart.items', Lang: 'de_DE', Value: '%d Artikel im Warenkorb' },
       ];

       for (const phrase of phrases) {
         await IntlTranslation.insert(phrase, InsertBehaviour.InsertOrIgnore);
       }
     }
   }
   ```

3. Edit a phrase from the admin panel. Write the row, then patch the running catalogue: `Intl` does not read the table again until it is resolved again.

   ```ts sample
   import { DI } from '@spinajs/di';
   import { Intl } from '@spinajs/intl';
   import { IntlTranslation } from '@spinajs/intl-orm';

   export async function setPhrase(key: string, lang: string, value: string): Promise<void> {
     const row = await IntlTranslation.where({ Key: key, Lang: lang }).first();
     if (row) {
       row.Value = value;
       await row.update();
     } else {
       await IntlTranslation.create({ Key: key, Lang: lang, Value: value });
     }

     const intl = DI.get(Intl);
     if (intl) {
       const locales = intl.Locales as Record<string, Record<string, string>>;
       locales[lang] = { ...locales[lang], [key]: value };
     }
   }
   ```

## How it works

1. Importing `@spinajs/intl-orm` registers `DbTranslationSource` with `@Injectable(TranslationSource)`, after the JSON and JS file sources of `@spinajs/intl`.
2. `Intl.resolve()` calls `load()` on every source in that order. `DbTranslationSource.load()` reads the whole table with `IntlTranslation.all()` and returns `{ [Lang]: { [Key]: Value } }`.
3. Each result is merged so that a phrase already loaded keeps its value: a phrase in a locale file wins over the same key in the table.

Details: [Database translation source](../05-database-translation-source.md), [Translation sources](../../intl/03-translation-sources.md).

## Variations

- **Find untranslated phrases.** The table makes a coverage report a query:

  ```ts sample
  import { defaultLanguage } from '@spinajs/intl';
  import { IntlTranslation } from '@spinajs/intl-orm';

  // keys present in the default language and missing in another one
  export async function missingPhrases(): Promise<Record<string, string[]>> {
    const rows = await IntlTranslation.all();
    const base = defaultLanguage();
    const baseKeys = rows.filter((r) => r.Lang === base).map((r) => r.Key);
    const languages = [...new Set(rows.map((r) => r.Lang))].filter((l) => l !== base);

    return Object.fromEntries(
      languages.map((lang) => {
        const present = new Set(rows.filter((r) => r.Lang === lang).map((r) => r.Key));
        return [lang, baseKeys.filter((k) => !present.has(k))];
      }),
    );
  }
  ```

  For phrases that are missing at runtime, see [Find and handle missing translations](../../intl/recipes/05-handle-missing-translations.md).
- **Ship only some phrases to a client.** Filter what the source returns, eg. drop `admin.*` keys from a storefront: see [Custom implementation](../05-database-translation-source.md#dbtranslationsource-custom-implementation).
- **Phrases in a table of your own.** Write your own `TranslationSource`: see [Load phrases from your own source](../../intl/recipes/04-load-phrases-from-your-own-source.md).
- **Reload everything.** To read the whole table again, for example on a signal from another instance, see [Reload phrases without a restart](../../intl/05-custom-intl-service.md#reload-phrases-without-a-restart).

## Pitfalls

- **Expecting the table to override a locale file.** The file sources load first and keep their phrases. Keep a phrase in the table or in a file, not in both.
- **Several app instances.** The patch in step 3 changes the catalogue of the process that ran it. The others keep the old text until they restart or reload.
- **Long keys.** `Key` is `string(32)` and `Lang` `string(6)`. MySQL and MSSQL reject or truncate longer values; SQLite does not. Use short keys (`cart.empty`) or widen the columns with [your own migration](../06-schema-and-migration.md#migration-widen-the-language-and-column-names).
- **Resolving `Intl` before `Orm`.** The source queries through the `IntlTranslation` model; with no open connection the boot fails. Resolve `Orm` first.

## See also

- [Database translation source](../05-database-translation-source.md)
- [Schema and migration](../06-schema-and-migration.md#intl_translations)
- [Load phrases from your own source](../../intl/recipes/04-load-phrases-from-your-own-source.md)
- [Translate your app into several languages](../../intl/recipes/01-translate-your-app.md)
