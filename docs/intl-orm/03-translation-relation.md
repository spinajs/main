# Translation relation

`IntlModelRelation` is the relation that `translate(lang)` attaches to a select builder. At compile time it adds an `IntlModelMiddleware`, which reads `intl_resources` after hydration and writes the values into the models. Replace or subclass them to change how translations are looked up, eg. to add a fallback language.

## How it works

1. [`translate(lang)`](02-query-translation.md) calls `container.resolve(IntlModelRelation, [lang, builder, modelDescriptor, builder.Owner])` on the builder's container, only for a model with at least one `@Translate` column. `@Inject(Container)` puts the container first; the array follows.
2. The constructor calls `NativeOrmRelation` with a fixed descriptor: `Name: 'Translations'`, `Type: RelationType.Many`, `TargetModel: IntlResource`, empty `ForeignKey` and `PrimaryKey`, `SourceModel: null`.
3. `NativeOrmRelation` builds the relation query: it resolves the `IntlResource` connection and a `'SelectQueryBuilder'` owned by the relation. The constructor sets its source to `intl_resources` under the relation alias.
4. `execute()` (inherited) runs no callback; `translate()` passes none.
5. The driver compiles the parent builder. `IntlModelRelation.compile()` adds `new IntlModelMiddleware(lang, relationQuery, modelDescriptor, parentRelation)` to the parent builder, once: `_compiled` guards a second `toDB()`.
6. After the parent query hydrates its models, `IntlModelMiddleware.afterHydration(models)`:
   1. returns `[]` for a model whose primary key is not one integer column. Otherwise it collects the primary key of each model; with none, it returns `[]` too;
   2. adds `whereIn('ResourceId', keys)`, `where('Resource', descriptor.Name)` and `where('Lang', lang)` to the relation query;
   3. adds an inner middleware that, for each model, calls `applyTranslations(model, rows)`: it calls `setLanguage(lang)` when the model is marked `@Translatable()`, copies each `Value` into the property named by `Column` and makes it the baseline of that column, so a loaded text is not saved as an edit;
   4. awaits the relation query.
7. `IntlModelRelation.translate()` is empty, so the internal query is never translated itself.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `IntlModelRelation` | Class token `IntlModelRelation`, `@NewInstance()`: one per `translate()` call. `@Inject(Container)`. The package registers nothing; it resolves the class itself. | `IntlModelRelation` | none | `DI.register(MyRelation).as(IntlModelRelation)` before the first translated query. Override `compile()` to install another middleware. |
| `IntlModelMiddleware` | Not in DI: `new`-ed in `IntlModelRelation.compile()`; implements `IQueryMiddleware` | `IntlModelMiddleware` | none | Subclass it and construct your subclass from an overridden `compile()`. Override `afterHydration()`. |

Constructor and members:

| Member | Meant to be overridden | Behaviour |
| --- | --- | --- |
| `IntlModelRelation(container, lang, query, modelDescriptor, parentRelation?)` | extend, keep the signature | `lang`, `modelDescriptor` are stored as protected `_lang`, `_mDescriptor`; the relation query is `_relationQuery`. |
| `IntlModelRelation.compile()` | yes | Adds the middleware; must set `_compiled = true` and return early when already set. |
| `IntlModelRelation.translate(lang)` | no | Empty. |
| `IntlModelMiddleware(lang, relationQuery, modelDescriptor, owner)` | extend, keep the signature | Stored as protected `_lang`, `_relationQuery`, `_description`, `_owner`. |
| `IntlModelMiddleware.afterHydration(models)` | yes | Loads and assigns translations as in step 6. |
| `IntlModelMiddleware.applyTranslations(model, rows)` | call it | Protected. Shows `IntlResource` rows on one model, a later row over an earlier one for the same column. Does nothing for a model whose primary key is not one integer column. Assigning the texts yourself makes them edits, which a later `update()` can write over the default-language text. |

### `IntlModelRelation`: custom implementation with a fallback language

A shop with partial translations wants German pages to show the English text, not the Polish base value, where a German row is missing. Subclass the middleware to read both languages, subclass the relation to install it, and register the relation under `IntlModelRelation` at startup, before the first translated query.

```ts sample
import { Container, DI, Inject, NewInstance } from '@spinajs/di';
import { ModelBase } from '@spinajs/orm';
import { IntlModelMiddleware, IntlModelRelation, IntlResource } from '@spinajs/intl-orm';

const FALLBACK_LANG = 'en_GB';

/** Applies FALLBACK_LANG rows first, then the requested language over them. */
export class FallbackIntlModelMiddleware extends IntlModelMiddleware {
  public async afterHydration(models: ModelBase[]): Promise<any[]> {
    const pk = this._description.PrimaryKey[0];
    const ids = models.map((m) => (m as any)[pk] as number);
    if (ids.length === 0) {
      return [];
    }

    const query = IntlResource.where('Resource', this._description.Name).whereIn('ResourceId', ids).whereIn('Lang', [FALLBACK_LANG, this._lang]);
    // keep IntlQueryMiddleware off the lookup itself
    query.Context.intl = { translate: false };
    const rows = await query;

    const inOrder = [FALLBACK_LANG, this._lang].flatMap((lang) => rows.filter((r) => r.Lang === lang));
    for (const model of models) {
      this.applyTranslations(
        model,
        inOrder.filter((r) => r.ResourceId === (model as any)[pk]),
      );
    }
    return models;
  }
}

@NewInstance()
@Inject(Container)
export class FallbackIntlModelRelation extends IntlModelRelation {
  public compile(): void {
    if (this._compiled) {
      return;
    }

    this._query.attachMiddleware(new FallbackIntlModelMiddleware(this._lang, this._relationQuery, this._mDescriptor, this.parentRelation!));
    this._compiled = true;
  }
}

export function useFallbackTranslations(): void {
  DI.register(FallbackIntlModelRelation).as(IntlModelRelation);
}
```

## Important behaviour

- The relation is resolved from the builder's container, which falls back to the root. A registration in the root container applies to every connection.
- `IntlModelRelation` lives in the parent builder's relation list. It adds no join and no column to the parent `SELECT`.
- The lookup filters on `descriptor.Name`, the class name, which must match the `Resource` written by [`TranslationHook`](01-translatable-models.md#saving-update-save-and-archive).
- The relation is added for every model with `@Translate` columns, also for a populated one whose key is not one integer column. The stock middleware skips such a model, and `applyTranslations()` does nothing for it. The stock middleware compares `ResourceId === primaryKey` strictly.
- `afterHydration()` runs a clone of the relation query, so a cloned select that shares the middleware can run too.

## Best practices

- Keep the `_compiled` guard in an overridden `compile()`. `toDB()` compiles a builder more than once, and without the guard the middleware is added twice.
- Set `Context.intl = { translate: false }` on any model query you run from inside the middleware, so [`IntlQueryMiddleware`](04-automatic-translation.md) does not try to translate it.
- Register the replacement once, at startup. `@NewInstance()` means every later `translate()` picks it up without uncaching.

## Related

- [Query translation](02-query-translation.md): `translate(lang)`, which resolves this relation.
- [Relations](../orm/06-relations.md): `NativeOrmRelation` and the relation lifecycle.
- [Query middlewares](../orm/30-query-middlewares.md): `IQueryMiddleware` hooks.
- [Lifetimes](../di/04-lifetimes.md): `@NewInstance()`.
