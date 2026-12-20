# Search and sort by a translated column

A German visitor types "lampe" into the shop search and expects the list sorted by the German names. The base table holds only the default-language text, so `where('Name', ...)` and `orderBy('Name')` do not see German. Search and order on `intl_resources` through the `IntlResource` model instead, then load the models translated.

## When to use

- A search box or a filter matches text the user reads in their language.
- A list must be in alphabetical order of the translated name, short or paged.

## What you need

- Packages: `@spinajs/intl-orm`, `@spinajs/intl`, `@spinajs/orm` and a driver
- Translated models: see [Store a model's text in several languages](01-store-model-text-in-several-languages.md)

## Steps

1. Search. In the default language the text is in the base table, so filter the model as usual. In any other language, select the matching keys from `intl_resources` as a sub-query and pass it to `whereIn()`. Both run as one statement, and the other conditions on the model still apply.

2. Sort a short list in memory. Load it translated and sort it with a collator of the language; it handles accents and the order rules of each language, which a database collation may not.

3. Page a long list in translated order. Order and page `intl_resources`, then load that page of models by key and put them back in that order.

```ts sample
import { defaultLanguage } from '@spinajs/intl';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { IntlResource, Translatable, Translate } from '@spinajs/intl-orm';
import type { TranslatableRow } from '@spinajs/intl-orm';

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
}

// intl_resources.Resource holds the model class name
function translatedNames(lang: string) {
  return IntlResource.where({ Resource: Product.name, Column: 'Name', Lang: lang });
}

export async function searchProducts(text: string, lang: string): Promise<Product[]> {
  if (lang === defaultLanguage()) {
    return await Product.where('Active', true).where('Name', 'like', `%${text}%`);
  }

  const matching = translatedNames(lang).where('Value', 'like', `%${text}%`).select('ResourceId');
  return await Product.where('Active', true).whereIn('Id', matching).translate(lang);
}

export async function activeProductsSorted(lang: string): Promise<Product[]> {
  const products = await Product.where('Active', true).translate(lang);
  const collator = new Intl.Collator(lang.replace('_', '-'));

  return products.sort((a, b) => collator.compare(a.Name, b.Name));
}

export async function productPage(lang: string, page: number, perPage: number): Promise<Product[]> {
  const names = await translatedNames(lang).orderBy('Value').skip(page * perPage).take(perPage);
  const ids = names.map((n) => n.ResourceId);

  const products = await Product.query().whereIn('Id', ids).translate(lang);
  const byId = new Map(products.map((p): [number, Product] => [p.Id, p]));

  return ids.map((id) => byId.get(id)).filter((p): p is Product => p !== undefined);
}
```

## How it works

- `IntlResource` is an ordinary model over `intl_resources`, one row per record, column and language. `Resource` is the class name and `ResourceId` the record's primary key, as a save in another language writes them.
- `whereIn('Id', subQuery)` compiles `Id IN ( SELECT ResourceId FROM intl_resources WHERE ... )`. See [Sub-queries](../../orm/05-query-builder.md#sub-queries).
- `IntlResource` has no `@Translate()` column and no relation, so the automatic translation leaves its queries alone.
- `translate(lang)` on the final query loads the names for display, in one more select.

Schema of the table: [`intl_resources`](../06-schema-and-migration.md#intl_resources).

## Variations

- **Search several columns.** Use `whereIn('Column', ['Name', 'Description'])` in the sub-query instead of one `Column`.
- **Search across languages.** Leave out `Lang` to find a product by any of its translated names, eg. for an admin search. The base-table name is not in `intl_resources`; match it on the model in the same query, inside a `where(function () { ... })` group so the `OR` does not widen the other conditions.
- **Default-language rows in the same order.** In the default language `productPage()` finds no rows in `intl_resources`; order the model itself there: `Product.where('Active', true).orderBy('Name').skip(page * perPage).take(perPage)`.

## Pitfalls

- **Filtering the model column in another language.**

  ```ts
  // Don't: matches the Polish base-table name, then shows German names that may not contain "lampe"
  await Product.where('Name', 'like', '%lampe%').translate('de_DE');

  // Do: match the German text
  await Product.query().whereIn('Id', translatedNames('de_DE').where('Value', 'like', '%lampe%').select('ResourceId')).translate('de_DE');
  ```

- **Records without a translation.** A product with no German row is not found by the German search and is missing from `productPage()`; it only shows, with its base name, where the model is queried directly. Translate every record, or merge the untranslated ones in explicitly.
- **Case and accents in `like`.** The comparison follows the database collation: SQLite's `LIKE` ignores case for ASCII letters only.
- **Different class name, different rows.** `Product.name` must be the class that saved the translations, not a subclass or a renamed copy.

## See also

- [Schema and migration](../06-schema-and-migration.md)
- [Return models in the caller's language](02-return-models-in-the-callers-language.md)
- [Query builder](../../orm/05-query-builder.md)
- [Page and stream large result sets](../../orm/recipes/06-page-and-stream-large-results.md)
