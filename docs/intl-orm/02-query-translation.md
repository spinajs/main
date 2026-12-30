# Query translation

`translate(lang)` on a model select builder loads the `intl_resources` rows for every model in the result and writes them into the translated properties. It is a query extension: `Orm.resolve()` adds it to every `SelectQueryBuilder`.

## How it works

1. Importing `@spinajs/intl-orm` registers `IntlQueryExtension` under `SelectQueryExtension`, and `Orm.resolve()` installs its `translate` on `SelectQueryBuilder`. The import also declares `translate()` on `ISelectQueryBuilder<T>`, and the member `intl` on the [builder's `Context`](../orm/30-query-middlewares.md#builder-context), with `declare module '@spinajs/orm'`.
2. `query.translate(lang)` checks its target:
   - `query.Owner` is an `IntlModelRelation` (the internal query that reads `intl_resources`): returns the builder unchanged.
   - `query.Model` is unset (`driver.select()` and other raw builders), or `query.Context.intl.translated` is already set: returns the builder unchanged.
   - The model has `@Translate` columns and its primary key is not one integer column: throws `InvalidOperation`, unless the builder is the query of a relation.
3. It sets `translated: true` in `query.Context.intl`, so [`IntlQueryMiddleware`](04-automatic-translation.md) and later `translate()` calls leave the builder alone.
4. For every relation already on the builder (`populate()` called earlier), it calls `relation.execute()` with a callback that calls `translate(lang)` on the relation query.
5. When the model has at least one `@Translate` column, it resolves an [`IntlModelRelation`](03-translation-relation.md) from the builder's container, calls its `execute()` and appends it to the builder's relations. A model without `@Translate` columns gets no `intl_resources` query.
6. It returns the builder.
7. When the query runs, the driver compiles it; `IntlModelRelation.compile()` adds an `IntlModelMiddleware` to the builder.
8. After hydration, `IntlModelMiddleware.afterHydration()` skips a model whose key is not one integer column. For any other it reads `intl_resources` for the hydrated primary keys, the model name and `lang`, calls `setLanguage(lang)` on each model marked `@Translatable()` and assigns each `Value` to its `Column`. The assigned texts are the baseline of their columns, not edits.

```mermaid
sequenceDiagram
  participant App
  participant Q as SelectQueryBuilder
  participant Rel as IntlModelRelation
  participant MW as IntlModelMiddleware
  participant DB
  App->>Q: Product.where(...).translate('en_GB')
  Q->>Rel: container.resolve(IntlModelRelation, ...)
  App->>Q: await
  Q->>DB: SELECT products
  Q->>Rel: compile()
  Rel->>Q: attachMiddleware(new IntlModelMiddleware(...))
  Q->>MW: afterHydration(models)
  MW->>DB: SELECT intl_resources WHERE ResourceId IN (...) AND Resource AND Lang
  MW->>Q: setLanguage(lang), assign values
  Q-->>App: translated models
```

## Configuration

`translate(lang)` reads no configuration. The language is the argument. The `intl_resources` query runs on the `default` connection; see [Schema and migration](06-schema-and-migration.md).

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ISelectQueryBuilder.translate(lang)` | `IntlQueryExtension` under `SelectQueryExtension`, installed by `Orm.resolve()` | `translateQuery` | none | Register a subclass of `IntlQueryExtension` with `@Injectable(SelectQueryExtension)`; it replaces the package's extension. |
| `BuilderContext.intl` | Not in DI: member of `query.Context`, `{ translate?: boolean; translated?: true }` | `undefined`; `translate()` sets `translated` | none | `query.Context.intl = { translate: false }` keeps `IntlQueryMiddleware` off a builder. Replace the object, do not edit it: clones share it. |
| `IntlModelRelation` | Class token, `@NewInstance()` | `IntlModelRelation` | none | See [Translation relation](03-translation-relation.md). |

### `translate()`: replace the extension

Replace the extension when every caller should get the same pre-processing, eg. short language codes from a URL mapped to the locales stored in `intl_resources.Lang`. A subclass of `IntlQueryExtension` replaces it, so `Orm.resolve()` installs your `translate` instead of the package's. An unrelated extension that also adds `translate` fails the boot with `ExtensionMethodCollision`. `translate()` exists only once the Orm has resolved; wrapping `SelectQueryBuilder.prototype.translate` at import no longer works.

```ts sample
import { Injectable } from '@spinajs/di';
import { QueryBuilder, SelectQueryExtension } from '@spinajs/orm';
import { IntlQueryExtension, translateQuery } from '@spinajs/intl-orm';

const LOCALE_BY_CODE: Record<string, string> = { en: 'en_GB', pl: 'pl_PL', de: 'de_DE' };

function translateByCode(this: QueryBuilder, lang: string): QueryBuilder {
  return translateQuery.call(this, LOCALE_BY_CODE[lang] ?? lang);
}

@Injectable(SelectQueryExtension)
export class LocaleCodeTranslation extends IntlQueryExtension {
  public readonly methods: SelectQueryExtension['methods'] = { translate: translateByCode };
}
```

The general pattern, with its caveats, is in [Scopes and builder extensions](../orm/16-scopes-and-builder-extensions.md#query-extensions).

## Important behaviour

- On a raw builder, or on the internal `intl_resources` query, `translate()` does nothing and returns the builder, so chaining still works but nothing is translated.
- Only relations added before `translate()` are visited. Call `populate()` first.
- A model with `@Translate` columns needs one integer primary key column: `translate()` throws `InvalidOperation` for a string, UUID or composite key. Such a model in a relation of the query is not refused: it shows its default-language text. So does a string or UUID key when `translate()` is called before the ORM has read the table and knows the type; later calls throw. The `intl_resources` query matches `ResourceId` with `===`, so a key the driver returns as text (a `BIGINT` on PostgreSQL) gets no values.
- Every row of a model marked `@Translatable()` gets `setLanguage(lang)`. A model with `@Translate` columns and no mark gets its values but holds no language: `update()` writes an edit of such a column to the base table, and leaves a column alone that was not edited.
- A row without a translation keeps its base-table value. There is no fallback language.
- The `intl_resources` query runs once per translated builder, after the main query; it is not a join.
- A `clone()` of a translated select is translated too: it carries the translation relation and the query's `Context`. A second `translate()` on the clone, or the automatic translation, adds nothing, and a clone of a query that opted out with `Context.intl = { translate: false }` stays untranslated. The clone keeps the source's language; to read another language, clone before `translate()`.
- The opt-out holds for that query only: a relation of a translated query is translated anyway, also when its `populate()` callback opts out.

## Best practices

- Prefer `translate()` on the query over [`row.translate()`](01-translatable-models.md) per entity: the query runs one `intl_resources` select for the whole result, the entity method one per entity.
- Call `translate()` only on queries of models marked `@Translatable()`.
- Call `translate()` last in the chain, after `where()` and `populate()`, and before `first()` or `await`.

## Patterns and antipatterns

```ts
// Don't: driver.select() has no Model, so translate() does nothing and the row keeps its base values
const row = await driver.select().from('products').where('Id', 1).translate('en_GB').first();

// Do: query through the model
const product = await Product.where('Id', 1).translate('en_GB').first();
```

## Examples

### List products in the shop language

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

  @Translate()
  public Name: string;

  public Price: number;

  public Active: boolean;
}

export async function activeProducts(lang: string): Promise<Product[]> {
  return await Product.where('Active', true).translate(lang);
}
```

### Translate entity by entity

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

  @Translate()
  public Name: string;

  public Active: boolean;
}

export async function activeProductsPerEntity(lang: string): Promise<Product[]> {
  const products = await Product.where('Active', true);
  await Promise.all(products.map((p) => p.translate(lang)));
  return products;
}
```

## Related

- [Translation relation](03-translation-relation.md): the relation and middleware `translate()` installs.
- [Automatic translation](04-automatic-translation.md): calls `translate()` for you from the request language.
- [Translatable models](01-translatable-models.md): `@Translate()`, `setLanguage()` and per-entity `translate()`.
- [Query middlewares](../orm/30-query-middlewares.md): `IQueryMiddleware` and its hooks.
