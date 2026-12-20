---
"@spinajs/intl-orm": major
---

The `Translatable` base class is removed. A translatable model extends `ModelBase`, is marked with the new `@Translatable()` decorator and takes its typing from the merged `TranslatableRow` interface:

```ts
// before
@Model('products')
export class Product extends Translatable {
  @Translate() public Name: string;
}

// after
export interface Product extends TranslatableRow {}

@Translatable()
@Model('products')
export class Product extends ModelBase<Product> {
  @Translate() public Name: string;
}
```

The mark installs `row.translate(lang?)` and `row.setLanguage(lang)`; a class that does not declare them does not compile. `registerTranslatable(Model)` marks a model of another package. `typescript-mix` and `@use(Translatable)` are no longer used.

Translations are saved by `TranslationHook`, a `ModelHook` for the marked models, instead of an overridden `update()`. In a non-default language:

- `save()` and `archive()` store the changed `@Translate()` columns in `intl_resources`, as `update()` does. They used to overwrite the default-language text of the row with the translation.
- The row is written as any model's: the update hooks, `@UpdatedAt`, `@Version`, the key check, the missing-table refusal and the relation keys apply, and `beforeBulk` / `afterBulk` no longer fire. The translated columns stay out of the row, also for a model never loaded.
- A translation-only update runs the update hooks once, also without `@UpdatedAt`. It then sends no statement and resolves `{ RowsAffected: 1, LastInsertId: 0 }`.
- The update hooks see the translation being saved. A value a before-update hook writes into a translated column is saved as the translation.
- `update(data)` applies `data` with `fill()`: only columns and relations of the model are taken.
- A model that was never loaded no longer writes `NULL` over a stored translation of a translated column the caller did not set.
- When a translation cannot be stored after the row was written, or an after-update hook of the model throws first, the translated columns still count as changed: repeat the write to store them.
- A translation-only write of a model without `@UpdatedAt` sends no UPDATE of the row, in `save()` as in `update()`, so a query middleware on that UPDATE (tenancy, authorization) and the `@Version` check do not see it.

The protected `Language` is now the public `TranslationLanguage`. It is not a column: it is never written or emitted by `dehydrate()`, and it is not taken from a row, from constructor data, `fill()` or `update(data)`, so a request body cannot choose the language a write lands in. A table column named `Language` is an ordinary column of the model. `refresh()` keeps the held language, also inside a request in another language.
