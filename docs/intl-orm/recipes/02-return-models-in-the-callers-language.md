# Return models in the caller's language

A catalogue endpoint lists products with their category, and each visitor reads them in their own language. Call `translate(lang)` on a model query to translate the whole result, related models included, in one extra query. With `@spinajs/intl-http`, the request language does it for you and your queries stay unchanged.

## When to use

- A list or detail endpoint returns translated models, with or without populated relations.
- A job, a mail or an export works in one user's language, outside HTTP.
- Some reads must keep the default-language values whatever the request language: exports, admin screens, internal lookups.

## What you need

- Packages: `@spinajs/intl-orm`, `@spinajs/intl`, `@spinajs/orm` and a driver; `@spinajs/intl-http` and `@spinajs/http` for the automatic HTTP case
- Models with `@Translate()` columns and some translations: see [Store a model's text in several languages](01-store-model-text-in-several-languages.md)

## Steps

1. Translate a query explicitly. Call `populate()` first, then `translate(lang)` last, before `await` or `first()`. The models come back with their translated values and `TranslationLanguage` set, so a later `update()` saves into that language.

   ```ts sample
   import { BelongsTo, Connection, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';
   import { Translatable, Translate } from '@spinajs/intl-orm';
   import type { TranslatableRow } from '@spinajs/intl-orm';

   export interface Category extends TranslatableRow {}

   @Translatable()
   @Connection('default')
   @Model('categories')
   export class Category extends ModelBase<Category> {
     @Primary()
     public Id: number;

     @Translate()
     public Title: string;
   }

   export interface Product extends TranslatableRow {}

   @Translatable()
   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     @Translate()
     public Name: string;

     public Active: boolean;

     public category_id: number;

     @BelongsTo(Category, 'category_id')
     public Category: SingleRelation<Category>;
   }

   export async function catalogue(lang: string): Promise<Array<{ id: number; name: string; category?: string }>> {
     // populate() first: translate() visits only the relations already on the builder
     const products = await Product.where('Active', true).populate('Category').translate(lang);

     return products.map((p) => ({ id: p.Id, name: p.Name, category: p.Category.Value?.Title }));
   }
   ```

2. In an HTTP app, let the request language drive it. Import `@spinajs/intl-http`: its middleware reads `?lang=`, the `lang` cookie or the `x-lang` header and runs the action in a store with that language. `IntlQueryMiddleware` then calls `translate()` on the selects of translated models when the language differs from `intl.defaultLocale`. The action has no language code in it.

   ```ts sample
   import '@spinajs/intl-http';
   import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';
   import { BelongsTo, Connection, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';
   import { Translatable, Translate } from '@spinajs/intl-orm';
   import type { TranslatableRow } from '@spinajs/intl-orm';

   export interface Category extends TranslatableRow {}

   @Translatable()
   @Connection('default')
   @Model('categories')
   export class Category extends ModelBase<Category> {
     @Primary()
     public Id: number;

     @Translate()
     public Title: string;
   }

   export interface Product extends TranslatableRow {}

   @Translatable()
   @Connection('default')
   @Model('products')
   export class Product extends ModelBase<Product> {
     @Primary()
     public Id: number;

     @Translate()
     public Name: string;

     @Translate()
     public Description: string;

     public Active: boolean;

     public category_id: number;

     @BelongsTo(Category, 'category_id')
     public Category: SingleRelation<Category>;
   }

   @BasePath('products')
   export class ProductsController extends BaseController {
     /** GET /products?lang=en_GB */
     @Get('/')
     public async list() {
       const products = await Product.where('Active', true).populate('Category');
       return new Ok(products.map((p) => ({ id: p.Id, name: p.Name, category: p.Category.Value?.Title })));
     }

     /** GET /products/7 with header x-lang: de_DE */
     @Get(':id')
     public async get(@Param() id: number) {
       const product = await Product.where('Id', id).populate('Category').firstOrFail();
       return new Ok({ id: product.Id, name: product.Name, description: product.Description, category: product.Category.Value?.Title });
     }
   }
   ```

3. Outside HTTP, open the store yourself. Resolve `AsyncLocalStorage` from DI and run the work in `store.run({ language })`; every select of a translated model inside is translated. To keep base values, set `Context.intl = { translate: false }` on one builder, or `noTranslate: true` on the whole store.

   ```ts sample
   import { AsyncLocalStorage } from 'node:async_hooks';
   import { DI } from '@spinajs/di';
   import { IIntlAsyncStorage } from '@spinajs/intl';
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
   }

   function intlStore(): AsyncLocalStorage<IIntlAsyncStorage> {
     return DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<IIntlAsyncStorage>;
   }

   // a feed for a German marketplace, built by a nightly job
   export async function germanFeed(): Promise<string[]> {
     return await intlStore().run({ language: 'de_DE' }, async () => {
       const products = await Product.where('Id', '>', 0);
       return products.map((p) => `${p.Sku};${p.Name}`);
     });
   }

   // an admin export that needs the base-table names even during a German request
   export async function baseNames(): Promise<string[]> {
     const query = Product.where('Id', '>', 0);
     query.Context.intl = { translate: false };

     const products = await query;
     return products.map((p) => p.Name);
   }
   ```

## How it works

- `translate(lang)` marks the builder as translated and adds an `IntlModelRelation` to it. After the products are hydrated, its middleware reads `intl_resources` once for all their keys, the model name and `lang`, calls `setLanguage(lang)` on each model and assigns the values. Populated relations get the same treatment on their own queries.
- `IntlQueryMiddleware` runs before every select of a model that has a `@Translate()` column or a relation. It skips when the store sets `noTranslate`, the builder's `Context.intl` sets `translate: false` or `translated`, or the language equals `intl.defaultLocale`.
- A model without `@Translate()` columns still gets its populated relations translated: an `OrderLine` that populates `Product` returns translated product names.

Details: [Query translation](../02-query-translation.md), [Automatic translation](../04-automatic-translation.md), [Request language](../../intl-http/01-request-language.md).

## Variations

- **Fall back to another language.** A missing row shows the default-language value. To show English where German is missing, replace `IntlModelRelation`: see [Custom implementation with a fallback language](../03-translation-relation.md#intlmodelrelation-custom-implementation-with-a-fallback-language).
- **Accept short codes.** Map `en` to the stored `en_GB` in one place by replacing the query extension: see [Replace the extension](../02-query-translation.md#translate-replace-the-extension).
- **Translate one loaded record.** `await product.translate('en_GB')` reads that record's rows only. Prefer the query form for lists: one `intl_resources` select for the whole result instead of one per record.
- **Choose the language another way.** `@spinajs/intl-http` does not read `Accept-Language` or a user profile. A middleware that runs after it can overwrite `req.storage.language`, and the queries follow: see [Custom language resolution](../../intl-http/03-custom-language-resolution.md).

## Pitfalls

- **`populate()` after `translate()`.** The relation added later is not translated. Put `translate()` last.
- **Language codes that do not match.** `translate('en')` finds nothing when the rows say `en_GB`. Keep `intl.locales`, the request values and the stored `Lang` on the same codes.
- **Filtering or sorting on a translated column.** `where('Name', ...)` and `orderBy('Name')` compare the default-language value in the base table, whatever language you translate to. See [Search and sort by a translated column](03-search-and-sort-by-a-translated-column.md).
- **Raw builders.** `driver.select().from('products')` has no model, so `translate()` returns it untranslated. Query through the model.
- **Saving a model read in a request.** It carries the request language, so `update()` saves into that language, not the base table. Call `setLanguage()` when the editor works in another language: the record then shows its default-language text again, and the texts of the request language are not saved in the new one.
- **Standalone code without a resolved store.** `guessLanguage()` reads `DI.get(AsyncLocalStorage)`, which returns only an instance already resolved. Call `DI.resolve(AsyncLocalStorage)` before `store.run()`, as above.

## See also

- [Query translation](../02-query-translation.md)
- [Automatic translation](../04-automatic-translation.md)
- [Translation relation](../03-translation-relation.md)
- [Translate in the language of the current request](../../intl/recipes/03-translate-per-request.md)
- [Load related records](../../orm/recipes/02-load-related-records.md)
