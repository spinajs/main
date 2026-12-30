# Translatable models

Mark the columns that have a value per language with `@Translate()`, and the model with `@Translatable()`. The rows then have `translate(lang?)` and `setLanguage(lang)`, typed by an interface you merge with the class: `export interface Product extends TranslatableRow {}`. The base table keeps the default-language value; every other language lives in `intl_resources`, one row per entity, column and language.

Use it for user-facing text stored in your own tables: product names, category titles, CMS page bodies.

## How it works

### Declaring

1. `@Translate()` runs at class definition. It finds the column descriptor named like the property and sets `IColumnDescriptor.Translate = true`. When the descriptor has no such column yet, it adds `{ Name, Translate: true }`; the ORM merges the rest from the table schema.
2. The decorator also sets `Translatable = true` on the model descriptor. The [automatic translation](04-automatic-translation.md) of selects reads this flag.
3. `@Translatable()` sets `RowTranslation = true` on the model descriptor and installs `translate()` and `setLanguage()` on the model's prototype with [`extendModel()`](../orm/02-models.md#members-a-package-adds-to-a-model). `TranslationHook` saves the rows of models that carry this flag. A subclass inherits the members and the flag. A class that does not declare the members does not compile.

### Loading one entity: `row.translate(lang?)`

1. `guessLanguage(lang)` from `@spinajs/intl` picks the language: the `lang` argument, else the `language` of the current `AsyncLocalStorage` store, else `intl.defaultLocale`.
2. `IntlResource.where({ ResourceId: this.PrimaryKeyValue, Resource: this.constructor.name, Lang })` loads the rows of this entity.
3. The row holds the chosen language in `TranslationLanguage`, so a later `update()` or `save()` saves into the same language. It remembers its default-language texts, and the texts of a language it held before make way for them.
4. Each row's `Value` is assigned to the property named by its `Column`, and becomes the [baseline](../orm/07-unit-of-work.md) of that column: a loaded translation is not an edit.

### Saving: `update()`, `save()` and `archive()`

`TranslationHook` is a [`ModelHook`](../orm/26-model-hooks.md) registered for the models marked `@Translatable()`. It runs around every update of such a row: `update()`, `archive()` and the updates of `save()`.

1. Before the write, after every other before-update hook (its `order` is the highest), `guessLanguage(row.TranslationLanguage)` picks the language: the one set by `translate()` or `setLanguage()`, else the async-storage language, else `intl.defaultLocale`.
2. When it equals `intl.defaultLocale`, the hook does nothing and the write goes to the base table.
3. Otherwise it sets `TranslationLanguage` to that language and notes the changed `@Translate()` columns from `changeSet()`: these are the translations to save.
4. `heldColumns()` names the `@Translate()` columns of the model, so the ORM [leaves them out of the row's UPDATE](../orm/26-model-hooks.md#columns-a-hook-stores-itself), with or without a snapshot. The base table keeps its default-language text.
5. The rest of the row is written as in the default language: the missing-table refusal, the key check, `@UpdatedAt`, `@Version`, the relation keys and the update hooks all apply. When only translations changed, the `UPDATE` still goes out: it writes `@UpdatedAt` and `@Version` alone, or sets one translated column to itself when the model has neither. So the tenancy and authorization middlewares are asked for a translation as for any other edit.
6. After the write, after every other after-update hook, one `IntlResource` per noted column is written with `insert(InsertBehaviour.InsertOrUpdate)`, one statement per column, in sequence. When the row write throws or writes no row, no translation is written, and the model keeps the translated values and counts them as changed.

`update()` returns the `UPDATE` result. `RowsAffected: 0` means that nothing was stored, the translations included: the key names no row, or a middleware narrowed the statement to other rows.

```ts sample
import { BeforeUpdate, Connection, Model, ModelBase, Primary, UpdatedAt } from '@spinajs/orm';
import { Translatable, Translate } from '@spinajs/intl-orm';
import type { TranslatableRow } from '@spinajs/intl-orm';
import { DateTime } from 'luxon';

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

  @UpdatedAt()
  public UpdatedAt: DateTime;

  @BeforeUpdate()
  public checkPrice() {
    if (this.Price < 0) throw new Error('price below zero');
  }
}

export async function renameInGerman(id: number, name: string): Promise<void> {
  const product = await Product.getOrFail(id);
  product.setLanguage('de_DE');
  // one UPDATE of UpdatedAt ( checkPrice() runs once ), then the de_DE row of intl_resources
  await product.update({ Name: name });
}
```

```mermaid
sequenceDiagram
  participant App
  participant M as ModelBase
  participant H as TranslationHook
  participant DB as base table
  participant R as intl_resources
  App->>M: update()
  M->>H: beforeUpdate, last
  alt language is intl.defaultLocale
    M->>DB: UPDATE changed columns WHERE pk
  else other language
    H->>H: note the changed @Translate columns
    M->>H: heldColumns()
    M->>DB: UPDATE changed non-translated columns ( and UpdatedAt, Version ) WHERE pk
    opt the UPDATE wrote the row
      M->>H: afterUpdate, last
      loop each noted column
        H->>R: INSERT ... ON DUPLICATE UPDATE (ResourceId, Resource, Column, Lang, Value)
      end
    end
  end
```

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Translate()` | property of a model | none | Sets `Translate = true` on the column descriptor; the column is then read from and written to `intl_resources` for non-default languages. |
| `@Translatable()` | model class | none | Installs `translate()` and `setLanguage()` on the model's rows and saves its `@Translate()` columns per language. The class has to declare the two members: merge it with an interface that extends `TranslatableRow`, or write `declare translate: TranslatableRow['translate'];` and the same for `setLanguage`. |

`registerTranslatable(Model)` marks a model of another package, whose class cannot carry the decorator. The members are not typed then.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `intl.defaultLocale` | `string` | `'en'` (from `@spinajs/intl`) | any locale name, max 6 characters in `intl_resources.Lang` | The language stored in the base table. A write puts translated columns into the base table only for this language. |
| `db.DefaultConnection` | `string` | none | a configured connection name | The connection behind `@Connection('default')`, which `IntlResource` uses. See [Connections](../orm/01-connections.md). |

```ts
intl: {
  defaultLocale: 'pl_PL',
  locales: ['pl_PL', 'en_GB'],
},
db: {
  DefaultConnection: 'main',
}
```

## Schema

`translate()` reads and `TranslationHook` writes [`intl_resources`](06-schema-and-migration.md#intl_resources).

| Column written | Value |
| --- | --- |
| `ResourceId` | `this.PrimaryKeyValue` |
| `Resource` | `this.constructor.name`, eg. `Product` |
| `Column` | the property name, eg. `Name` |
| `Lang` | the chosen language |
| `Value` | the property value |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `TranslationHook` | `ModelHook` list, registered for models marked `@Translatable()`; singleton | `TranslationHook` | none | Add your own [`ModelHook`](../orm/26-model-hooks.md) beside it for an extra step. To replace it, register a subclass with `@Injectable(ModelHook, { when })` and call `DI.unregister(TranslationHook)` before the first write. |
| `@Translate()` and `IColumnDescriptor.Translate` | Not in DI: a `declare module '@spinajs/orm'` augmentation plus a property decorator | `@Translate()` | Set `Translate` on a descriptor yourself, eg. in your own decorator built on `extractDecoratorPropertyDescriptor` | Read `descriptor.Columns.filter((c) => c.Translate)` in your own code to find translatable columns. |

Members of a row of a marked model (`TranslatableRow`):

| Member | Behaviour |
| --- | --- |
| `translate(lang?)` | Loads the rows of this entity and language into the properties; sets `TranslationLanguage`. A column without a row shows its default-language text. |
| `setLanguage(lang)` | Sets `TranslationLanguage` without loading anything. When the language changes, each translated column shows its default-language text again, except one with an unsaved edit: the edit stays and is saved in the new language. Called by `IntlModelMiddleware` after a query translation. |
| `TranslationLanguage` | The language the row holds and saves into. Not a column: it is never written to the table, not in `dehydrate()`, and not taken from a row, from the constructor data, `fill()` or `update(data)`, so a request body cannot choose the language a write lands in. A model loaded without `translate()` holds no language: it saves in the request's language, or into the base row when there is none. `refresh()` keeps the held language, also inside a request in another language, where it loads the texts of that request's language: call `translate()` after it to load the held one. When the row holds the default language, load it again and call `setLanguage()` instead: `translate()` has no rows to load then. |

### Deleting translations with their entity

The package does not delete translations when an entity is deleted. Delete them once `destroy()` reports that it deleted the row:

```ts sample
import { rowsAffected } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';
import { IntlResource } from '@spinajs/intl-orm';

/** Deletes an entity with its translations. False when no row was deleted. */
export async function destroyTranslated(entity: ModelBase): Promise<boolean> {
  return await IntlResource.transaction(async () => {
    const result: unknown = await entity.destroy();
    if (rowsAffected(result) === 0) return false;

    // a soft-deleted entity can come back, with its translations
    if (!entity.ModelDescriptor?.SoftDelete?.DeletedAt) {
      await IntlResource.destroy().where({ Resource: entity.constructor.name, ResourceId: entity.PrimaryKeyValue });
    }
    return true;
  });
}
```

An `afterDelete` hook would see the same: it runs only when the `DELETE` removed the row. The function above keeps both deletes in one transaction and tells the caller whether the entity was there.

The transaction covers both deletes when the entity is on the `default` connection, where `IntlResource` lives.

## Important behaviour

- The `Resource` value is the class name (`this.constructor.name`). Renaming a model class, or a bundler that mangles class names, orphans its translations.
- `ResourceId` is an `int` column, so a model with `@Translate()` columns needs one integer primary key column (`NUMERIC` counts as one). With a string, UUID or composite key it cannot be translated:
  - `translate()` of a query or a row and `setLanguage()` throw `InvalidOperation` for every language, the default one too. So does an update that changes a `@Translate()` column in a non-default language, before the row is written.
  - A plain select in a request in another language shows the default-language text, and so does such a model when another model populates it, also under `translate()`. An update of its other columns works in every language. The row then holds the language of that update: load it again before you edit a `@Translate()` column in the default language.
- In a non-default language a write covers only changed columns, judged against the snapshot taken when the entity was loaded or last saved. A loaded translation is part of that snapshot, so it is written again only after an edit.
- After `setLanguage()` alone a translated column is compared with its default-language text, because the stored translation was not read: a value equal to that text is no change. Call `translate(lang)` first to compare with the stored translation.
- `save({ reload: true })`, and `refresh()` outside a request in another language, read the table row: the translated columns without an edit then show the default-language text. Call `translate(lang)` after them. They do not renew the default-language text a row remembers while it holds another language: when somebody else may have changed it, load the row again before you change its language.
- `save()` and `archive()` store translations as `update()` does. `save()` does it for every changed row of the graph, each in its own language.
- A write in a non-default language issues one `UPDATE` plus one upsert per translated column. `save()` runs them in its transaction when the model is on the `default` connection too; `update()` and `archive()` open none. When an upsert fails outside a transaction, the row stays written. The translated columns still count as changed, also when an after-update hook of the model throws before the upsert, so repeating the write stores them. Wrap the call in `Model.transaction()` when a partial write matters.
- A model that was never loaded (`new Product({ Id: 1, Price: 5 })`) has no snapshot, so every column counts as changed. In a non-default language it writes a translation only for a translated column it was given; one left unset (or still at its column default) keeps the stored translation. To clear a translation of such a model pass the value in the data (`update({ Text: null })`): assigning the column's default value is not seen. Do not change the language of such a model after `translate()`: it does not know its default-language text, so the loaded translation stays and is saved in the new language. Load the row instead.
- A translation-only update of a model with `@UpdatedAt` still writes `UpdatedAt` and runs the update hooks once, so an ETag or a cache that reads `UpdatedAt` sees the edit. Without `@UpdatedAt` its `UPDATE` changes no value, or moves `@Version` alone, and the update hooks run once too.
- The update hooks see the translation being saved, and they run for a translation-only update too. A value a before-update hook writes into a translated column is saved as the translation.
- An insert is not language-aware: it always writes the texts the entity shows to the base table, whatever the current language, and the entity remembers them as its default-language texts. The same holds for `insert(InsertBehaviour.InsertOrUpdate)` of a loaded entity.
- `destroy()` leaves the entity's `intl_resources` rows behind; see [Deleting translations with their entity](#deleting-translations-with-their-entity).
- Bulk writes (`Product.update({ ... }).where(...)`) have no instance: they write translated columns to the base table.
- `translate()` assigns only the columns that have a row. A column without a row in that language shows its default-language text, or its unsaved edit; there is no fallback language.
- `translate(defaultLocale)` brings the default-language texts back on an entity that holds another language. On one that holds the default language already it changes nothing, also after a `refresh()` inside a request in another language loaded that language's texts.
- `TranslationHook` reads `intl.defaultLocale` with `@Config()`; `translate()` and `setLanguage()` of a row read it from the root container.
- Inside an async-storage store whose `language` is not the default, every model select passes through [`IntlQueryMiddleware`](04-automatic-translation.md). The `IntlResource` select of `translate()` has no `@Translate` columns, so no translation is attached to it.

## Best practices

- Do not extend a package class for translations: the model extends `ModelBase`, the interface gives the typing and the decorator the behaviour. Other packages' marks (`@History()`, `@Auditable()`) then fit on the same model.
- Call `translate(lang)` or `setLanguage(lang)` before editing, so `update()` saves into the language you mean and not into the ambient one.
- Keep model class names stable once translations exist; they are the `Resource` key.
- Keep translated property names within 16 characters: `intl_resources.Column` is `string(16)`.

## Upgrading from 3.x

The `Translatable` base class is gone; `Translatable` is now the decorator.

```ts
// before (3.x)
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

- The protected `Language` is the public `TranslationLanguage`. A table column named `Language` is now an ordinary column of the model.
- A translation-only update runs the update hooks, and the hooks see the translation instead of the stored text.
- `save()` and `archive()` in a non-default language store the translation. They used to overwrite the row's default-language text with it.
- `refresh()` keeps the held language, also inside a request in another language.
- A base model of your own that overrode `update()`, `translate()` or `destroy()` becomes a [`ModelHook`](../orm/26-model-hooks.md). After hooks run only for a row the statement wrote.

## Patterns and antipatterns

```ts
// Don't: with no language set and no store language, the English name overwrites the base-table value
await product.update({ Name: 'Desk lamp' });

// Do
product.setLanguage('en_GB');
await product.update({ Name: 'Desk lamp' });
```

## Examples

### Edit the English title of a CMS page

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Translatable, Translate } from '@spinajs/intl-orm';
import type { TranslatableRow } from '@spinajs/intl-orm';

export interface CmsPage extends TranslatableRow {}

@Translatable()
@Connection('default')
@Model('cms_pages')
export class CmsPage extends ModelBase<CmsPage> {
  @Primary()
  public Id: number;

  public Slug: string;

  @Translate()
  public Title: string;

  @Translate()
  public Body: string;
}

export async function editEnglishTitle(id: number, title: string): Promise<void> {
  const page = await CmsPage.getOrFail(id);

  // loads Title and Body in en_GB, so Body is saved back unchanged
  await page.translate('en_GB');
  page.Title = title;
  await page.update();
}
```

### Save in the language of the current request

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import { IIntlAsyncStorage } from '@spinajs/intl';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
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

// @spinajs/intl-http fills the same store for every HTTP request; this runs it by hand.
export async function retitleAs(lang: string, id: number, title: string): Promise<void> {
  const category = await Category.getOrFail(id);
  const store = DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<IIntlAsyncStorage>;

  // no setLanguage(): update() takes the language from the store
  await store.run({ language: lang }, async () => {
    category.Title = title;
    await category.update();
  });
}
```

## Related

- [Query translation](02-query-translation.md): translates a whole result set and calls `setLanguage()` on each model.
- [Schema and migration](06-schema-and-migration.md): the `intl_resources` table and the `IntlResource` model.
- [Models](../orm/02-models.md): the ORM decorators `@Translate()` sits next to.
- [Model hooks](../orm/26-model-hooks.md): the mechanism `TranslationHook` saves with.
- [Model API](../orm/03-model-api.md): `ModelBase.update()` and the other writes.
