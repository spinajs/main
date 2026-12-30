# Store a model's text in several languages

A shop sells in Polish, English and German, and every product has a name and a description per language. Mark those columns with `@Translate()` and the model with `@Translatable()`: the `products` row keeps the default-language text, every other language goes to `intl_resources`, and the model reads and saves in whichever language you set.

## When to use

- User-facing text in your own tables needs a value per language: product names, category titles, CMS page bodies.
- Editors add translations over time, after the record exists in the default language.
- You do not want a `name_en`, `name_de` column per language, or a schema change for every new language.

## What you need

- Packages: `@spinajs/intl-orm`, `@spinajs/intl`, `@spinajs/orm` and a driver (`@spinajs/orm-sqlite` in the samples)
- A booted `Orm` with a `default` connection: see [Map a table to a model and query it](../../orm/recipes/01-model-a-table-and-query-it.md)
- An integer primary key on the translated table: `intl_resources.ResourceId` is an `int`

## Steps

1. Set the default language and the languages you serve. `intl.defaultLocale` is the language of the base table; it defaults to `'en'`.

   ```js
   export default {
     intl: {
       defaultLocale: 'pl_PL',
       locales: ['pl_PL', 'en_GB', 'de_DE'],
     },
   };
   ```

2. Import `@spinajs/intl-orm` once in your app entry and write the migration for your own table. The import registers the package's migration `IntlOrm_2022_06_28_01_13_00`, which creates `intl_resources` and `intl_translations`. Apply both with `npx spinajs migrate-up`, as in [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md); `Orm` refuses to boot while either is pending.

   ```ts sample
   import '@spinajs/intl-orm';
   import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

   @Migration('default')
   export class CreateProducts_2026_12_13_09_00_00 extends OrmMigration {
     public async up(connection: OrmDriver): Promise<void> {
       await connection.schema().createTable('products', (table) => {
         table.increments('Id');
         table.string('Sku', 32).notNull().unique();
         // default-language text; translations live in intl_resources
         table.string('Name', 255).notNull();
         table.text('Description');
         table.decimal('Price', 10, 2).notNull();
       });
     }

     public async down(connection: OrmDriver): Promise<void> {
       await connection.schema().dropTable('products').ifExists();
     }
   }
   ```

3. Declare the model. Put `@Translatable()` on the class, merge it with an interface that extends `TranslatableRow` for the typing, and put `@Translate()` on each column that has a value per language.

4. Create the record in the default language, then add translations: `setLanguage(lang)` picks the language `update()` saves into.

5. Read a record in a language with `translate(lang)`.

   ```ts sample
   import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
   import { Translatable, Translate } from '@spinajs/intl-orm';
   import type { TranslatableRow } from '@spinajs/intl-orm';

   export interface Product extends TranslatableRow {}

   @Translatable()
   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     public Sku: string;

     @Translate()
     public Name: string;

     @Translate()
     public Description: string;

     public Price: number;
   }

   // insert() is not language-aware: the text goes to the products row, in the default language
   export async function addProduct(sku: string, name: string, description: string, price: number): Promise<Product> {
     return await Product.create({ Sku: sku, Name: name, Description: description, Price: price });
   }

   export async function translateProduct(id: number, lang: string, text: Partial<Pick<Product, 'Name' | 'Description'>>): Promise<void> {
     const product = await Product.getOrFail(id);
     product.setLanguage(lang);

     // one intl_resources upsert per column given; the products row keeps its default-language text
     await product.update(text);
   }

   export async function productIn(id: number, lang: string): Promise<Product> {
     const product = await Product.getOrFail(id);
     await product.translate(lang);
     return product;
   }

   export async function demo(): Promise<void> {
     const lamp = await addProduct('LAMP-01', 'Lampka biurkowa', 'Lampka LED z regulacją jasności', 49);
     await translateProduct(lamp.Id, 'en_GB', { Name: 'Desk lamp', Description: 'Dimmable LED lamp' });
     await translateProduct(lamp.Id, 'de_DE', { Name: 'Schreibtischlampe' });

     const german = await productIn(lamp.Id, 'de_DE');
     // Name: 'Schreibtischlampe', Description: 'Lampka LED z regulacją jasności' (no de_DE row)
     console.log(german.Name, german.Description);
   }
   ```

   After `demo()` the tables hold:

   | Table | Rows |
   | --- | --- |
   | `products` | `Id 1, Sku LAMP-01, Name 'Lampka biurkowa', Description 'Lampka LED z regulacją jasności', Price 49` |
   | `intl_resources` | `(1, Product, Name, en_GB, 'Desk lamp')`, `(1, Product, Description, en_GB, 'Dimmable LED lamp')`, `(1, Product, Name, de_DE, 'Schreibtischlampe')` |

## How it works

- `@Translate()` sets `Translate = true` on the column descriptor. The ORM still reads and writes the column in the base table; `@Translatable()` keeps it out of the row when you save in another language.
- `update()` picks its language with `guessLanguage(row.TranslationLanguage)`: the language from `setLanguage()` or `translate()`, else the language of the current request or job, else `intl.defaultLocale`. In the default language it is the `update()` of any model. `save()` and `archive()` pick it the same way.
- In another language it writes the changed non-translated columns, if any (hooks, `@UpdatedAt`, `@Version` apply), then upserts one `intl_resources` row per changed translated column, keyed by the primary key, the class name, the column and the language.
- `translate(lang)` loads this record's rows for `lang` and assigns each value to its property. Columns without a row show the default-language value, also when the record held another language before.

The full flow and every edge case are in [Translatable models](../01-translatable-models.md).

## Variations

- **Save in the request language.** Without `setLanguage()`, `update()` takes the language of the current async-storage store, which `@spinajs/intl-http` fills for every request. See [Save in the language of the current request](../01-translatable-models.md#save-in-the-language-of-the-current-request).
- **Make the row and its translations atomic.** In a non-default language `update()` sends one `UPDATE` and one upsert per column, with no transaction. Both tables are on `default` here, so a transaction covers them:

  ```ts
  await Product.transaction(async () => {
    product.setLanguage('en_GB');
    await product.update({ Name: 'Desk lamp', Price: 45 });
  });
  ```

  See [Run several writes in one transaction](../../orm/recipes/04-run-writes-in-a-transaction.md).
- **Delete translations with the record.** `destroy()` leaves the `intl_resources` rows behind. A function that deletes both in one transaction is in [Deleting translations with their entity](../01-translatable-models.md#deleting-translations-with-their-entity).
- **Ship translations with a release.** Seed `IntlResource` rows in a migration's `data()`: see [Seed English product names](../06-schema-and-migration.md#seed-english-product-names).

## Pitfalls

- **Saving without a language.** With no language set and no request language, `update()` writes the base table:

  ```ts
  // Don't: the English name overwrites the Polish one in the products row
  await product.update({ Name: 'Desk lamp' });

  // Do
  product.setLanguage('en_GB');
  await product.update({ Name: 'Desk lamp' });
  ```

- **Creating in a non-default language.** `create()` and `insert()` always write the base table. Create the record in the default language first, then add translations.
- **Renaming the model class.** `intl_resources.Resource` holds the class name (`Product`). A rename, or a bundler that mangles class names, orphans every translation.
- **Long names on MySQL or MSSQL.** `Resource` holds 32 characters, `Column` 16 and `Lang` 6 (`en_GB` fits, `zh_Hant` does not). SQLite does not enforce the lengths, so tests pass and production rejects or truncates. Widen them with [your own migration](../06-schema-and-migration.md#migration-widen-the-language-and-column-names).
- **String, UUID or composite keys.** Translations are stored by one integer key. A model with another key cannot be translated: a plain read shows its default-language text in every language, and `translate()`, `setLanguage()` or saving a translation throws `InvalidOperation`.
- **Expecting a fallback language.** A column without a row in the requested language keeps the default-language value, not the value of a "closer" language. See [Return models in the caller's language](02-return-models-in-the-callers-language.md#variations) for a fallback.

## See also

- [Translatable models](../01-translatable-models.md)
- [Schema and migration](../06-schema-and-migration.md)
- [Return models in the caller's language](02-return-models-in-the-callers-language.md)
- [Model API](../../orm/03-model-api.md)
