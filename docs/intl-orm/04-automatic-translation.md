# Automatic translation

`IntlQueryMiddleware` is a `QueryMiddleware` that calls [`translate(lang)`](02-query-translation.md) on selects of models with a `@Translate()` column or a relation, when the current language differs from `intl.defaultLocale`. With `@spinajs/intl-http` installed, a request with `?lang=en_GB` gets English model values without any `translate()` call in your code.

## How it works

1. Importing `@spinajs/intl-orm` registers `IntlQueryMiddleware` with `@Injectable(QueryMiddleware, { when: forQueries({ models, methods: [QueryMethod.SELECT] }) })`, where `models` accepts a model with a `@Translate()` column or a relation (see [Registering for some queries](../orm/30-query-middlewares.md#registering-for-some-queries)). Only selects of such models hold it; inserts, updates, deletes, schema builders and queries without a model do not.
2. A builder sorts its middlewares by `order`. `IntlQueryMiddleware.order` is `1000`, so it runs after middlewares with a lower order, eg. the access guard of `@spinajs/authz-orm`.
3. `beforeQueryExecution(builder)` stops at the first check that fails (checks 3 and 4 and the select test of 5 repeat the registration condition, for a subclass registered without it):
   1. The current store of the DI `AsyncLocalStorage` has no `language`, its `language` is `intl.defaultLocale`, or it has `noTranslate: true`: skip.
   2. `builder.Context.intl.translate` is `false`: skip.
   3. `builder.Model` is unset (raw builder): skip.
   4. The model descriptor has no `@Translate()` column (`Translatable`, set by the decorator) and no relation: skip, as there is nothing to translate. Internal models of other packages therefore read the same in every language.
   5. The builder is not a `SelectQueryBuilder`, or `builder.Context.intl.translated` is set: skip.
4. When no check stopped it, the middleware calls `builder.translate(language)` with the `language` of the store. A model with `@Translate()` columns whose primary key is not one integer column has no translations: it keeps its default-language text without an error, and only its populated relations are translated.
5. The query then compiles and runs; [`IntlModelRelation`](03-translation-relation.md) loads the translations after hydration.

```mermaid
sequenceDiagram
  participant HTTP as IntlHttpMiddleware (@spinajs/intl-http)
  participant ALS as AsyncLocalStorage store
  participant Ctrl as Controller action
  participant Q as SelectQueryBuilder
  participant MW as IntlQueryMiddleware
  HTTP->>ALS: req.storage.language = ?lang / cookie / x-lang header / default
  Ctrl->>Q: Product.where(...)
  Q->>MW: beforeQueryExecution(builder)
  MW->>ALS: getStore()
  alt language != intl.defaultLocale
    MW->>Q: translate(language)
  end
  Q-->>Ctrl: models
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `intl.defaultLocale` | `string` | `'en'` (from `@spinajs/intl`) | any locale name | The language that needs no translation. Selects run untranslated when the current language equals it. |
| `intl.queryParameter` | `string` | `'lang'` (from `@spinajs/intl`) | any name | Read by `@spinajs/intl-http`, not by this package: the query parameter, cookie and `x-<name>` header the request language comes from. |

```ts
intl: {
  defaultLocale: 'pl_PL',
  locales: ['pl_PL', 'en_GB'],
  queryParameter: 'lang',
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `IntlQueryMiddleware` | `QueryMiddleware` list, registered for selects of models with a `@Translate()` column or a relation (step 1), also under its own class; singleton. | `IntlQueryMiddleware` | none | Subclass it and override `beforeQueryExecution()`; register the subclass with `@Injectable(QueryMiddleware)`, then `DI.unregister(IntlQueryMiddleware)` and `DI.uncache(QueryMiddleware)` before the first query. The subclass does not inherit the registration condition: without a `when` every builder holds it, and the inherited checks still skip what the stock one skips. Change `order` in the subclass to move it in the pipeline. |
| `BuilderContext.intl` | Not in DI: member of [`query.Context`](../orm/30-query-middlewares.md#builder-context) | `undefined` | none | Set `{ translate: false }` on one builder to skip it. |
| `IIntlAsyncStorage` (`@spinajs/intl`) | The store of the DI `AsyncLocalStorage` | filled by `@spinajs/intl-http` per request | your own `store.run({ language })` | Run code in a store with `language` set to translate it outside HTTP, or with `noTranslate: true` to keep its selects untranslated. |

Members of `IntlQueryMiddleware`:

| Member | Meant to be overridden | Behaviour |
| --- | --- | --- |
| `order` | yes | `1000`. Lower runs first. |
| `beforeQueryExecution(builder)` | yes | The checks in step 3, then `translate()` with the language of the store. Synchronous. |

### `IntlQueryMiddleware`: custom implementation

Replace it when you need another skip rule, eg. to leave alone every query of a model without `@Translate` columns, populated relations included. The stock middleware calls `translate()` on every select of a model with a `@Translate()` column or a relation; without such a column that only translates the relations. Call the setup function after `@spinajs/intl-orm` is imported and before the first query: `@Injectable` registers the stock class at import time, and the cached singleton keeps coming back until the list is uncached.

```ts sample
import { DI, Injectable } from '@spinajs/di';
import { extractModelDescriptor, QueryBuilder, QueryMiddleware } from '@spinajs/orm';
import { IntlQueryMiddleware } from '@spinajs/intl-orm';

@Injectable(QueryMiddleware)
export class TranslatableOnlyQueryMiddleware extends IntlQueryMiddleware {
  public beforeQueryExecution(builder: QueryBuilder): void {
    const descriptor = builder.Model ? extractModelDescriptor(builder.Model) : null;
    if (!descriptor || !descriptor.Columns.some((c) => c.Translate)) {
      return;
    }

    super.beforeQueryExecution(builder);
  }
}

export function useTranslatableOnlyMiddleware(): void {
  DI.unregister(IntlQueryMiddleware);
  DI.uncache(QueryMiddleware);
}
```

## Important behaviour

- Every select of a model with a `@Translate` column or a relation gets `translate()`; a model with neither is skipped (step 3.4). For a model without `@Translate` columns, `translate()` adds no `intl_resources` query and only translates the populated relations.
- Inserts, updates and deletes are never translated. Saving in a language is the job of [`@Translatable()`](01-translatable-models.md#saving-update-save-and-archive).
- The middleware gets `AsyncLocalStorage` from its container without creating it, so it sees only an instance that something already resolved. `@spinajs/http` controllers resolve it; standalone code calls `DI.resolve(AsyncLocalStorage)` before `store.run()`.
- On a runtime without `AsyncLocalStorage` (browser, Electron renderer), there is no store, so nothing is translated.
- The middleware is resolved from the root container and applies to every connection.

## Best practices

- Set `Context.intl = { translate: false }` on reports, exports and internal lookups that must read base values whatever the request language.
- Keep `order` above the authorization middlewares, so translation runs on queries already scoped by them. `1000` does this.
- Drive the language through the async-storage store (`@spinajs/intl-http`, or `store.run({ language })` in jobs), not by calling `translate()` in every repository method.

## Patterns and antipatterns

```ts
// Don't: language is the only thing the job needs, yet every select in it is translated
await store.run({ language: 'en_GB' }, () => exportProducts());

// Do: keep the language and turn translation off for the whole store
await store.run({ language: 'en_GB', noTranslate: true }, () => exportProducts());

// Or opt one builder out
const query = Product.where('Id', '>', 0);
query.Context.intl = { translate: false };
await query;
```

## Examples

### Export base-language product names during an English request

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
}

export async function exportProductNames(): Promise<string[]> {
  const query = Product.where('Id', '>', 0);
  query.Context.intl = { translate: false };

  const products = await query;
  return products.map((p) => p.Name);
}
```

### Translate a nightly feed job to English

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

  @Translate()
  public Name: string;
}

export async function buildEnglishFeed(): Promise<string[]> {
  const store = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<IIntlAsyncStorage>;

  return await store.run({ language: 'en_GB' }, async () => {
    const products = await Product.where('Id', '>', 0);
    return products.map((p) => `${p.Id};${p.Name}`);
  });
}
```

## Related

- [Query translation](02-query-translation.md): the `translate()` call this middleware makes.
- [Query middlewares](../orm/30-query-middlewares.md#query-middleware-hooks): `QueryMiddleware` hooks and ordering.
- [Multiple implementations](../di/06-multiple-implementations.md): `Array.ofType`, `DI.unregister()` and list resolution.
- `@spinajs/intl-http`: `IntlHttpMiddleware` fills `language` in the request store.
