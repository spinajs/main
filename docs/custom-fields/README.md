# `@spinajs/custom-fields`

Custom fields for ORM models: fields that an application defines at run time, not in code. Each field has a type, labels per language and rules. Definitions have a table of their own; values go to the [metadata table](../orm/15-metadata-models.md) of the model.

## Install

```sh
npm install @spinajs/custom-fields
```

Import the package before the `Orm` resolves, so its model and its migration are registered. The `spinajs` command does not load the imports of the app: also list the module that imports the package in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration). Then run `npx spinajs migrate-up`.

## Quick start

Mark a model that has a metadata relation, define its fields, then read and write them on a row.

```ts sample
import { CustomFieldDefinitions, CustomFields } from '@spinajs/custom-fields';
import type { CustomFieldsRow } from '@spinajs/custom-fields';
import { Autoinject, Injectable } from '@spinajs/di';
import { Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('customers_metadata')
export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
  @Hidden()
  public customer_id: number;
}

// Types customFields() on the rows; @CustomFields() does not compile without it.
export interface Customer extends CustomFieldsRow {}

@CustomFields()
@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Customer>;
}

@Injectable()
export class CustomerForm {
  @Autoinject(CustomFieldDefinitions)
  protected Definitions: CustomFieldDefinitions;

  public async addRating(): Promise<void> {
    await this.Definitions.define('customers', { key: 'rating', type: 'integer', labels: { en: 'Rating' }, options: { min: 1, max: 5 }, sortable: true });
  }

  /** The keys of the fields to show, in the order of the form. */
  public async keys(): Promise<string[]> {
    const { fields } = await this.Definitions.of('customers');
    return fields.map((f) => f.Key);
  }

  public async rate(id: number, rating: number): Promise<unknown> {
    const customer = await Customer.getOrFail(id);
    const values = await customer.customFields().load();
    await values.set('rating', rating).save();
    return customer.dehydrate(); // { Id: 1, meta: { rating: 5 } }
  }
}
```

## Marked models

| Option of `@CustomFields()` | Default | Meaning |
| --- | --- | --- |
| `relation` | `Metadata` | The `MetadataRelation` that holds the values |
| `entity` | The table name | Names the model in the definitions |

- For a model of another package call `registerCustomFields(User)` before the application boots. After the boot both refuse. Type its rows with a module augmentation:

  ```ts sample
  import { registerCustomFields } from '@spinajs/custom-fields';
  import type { CustomFieldsRow } from '@spinajs/custom-fields';
  import { User } from '@spinajs/users';

  declare module '@spinajs/users' {
    interface User extends CustomFieldsRow {}
  }

  registerCustomFields(User);

  export const valuesOf = (user: User) => user.customFields();
  ```

- Custom fields are answered under the property `meta`, so a marked model has no column and no relation of that name.
- The relation is a `@HasMany` of a `MetadataModel` whose table has the columns `Key`, `Type` and `Value`, and it is the only one to that metadata model.
- Give that table a [unique index](../orm/15-metadata-models.md#best-practices) on the foreign key and `Key`. Without it two saves at the same time can store a value twice, and a sort by the field then repeats the row.
- When the key of the marked model has `@Uuid()`, put `@Uuid()` on the foreign key of the metadata model too. Without it the values are saved, but no filter finds them on SQLite, and PostgreSQL refuses the write.
- The model has no member `customFields` of its own, or the mark is refused with `ExtensionMethodCollision`.
- The line `declare customFields: CustomFieldsRow['customFields'];` in the class types the rows as well as the merged interface.
- Two models cannot share an entity. A subclass of a marked model uses the fields of its base.
- A mark that breaks a rule about the table or the relation is refused at the first use of `CustomFieldModels`, because the tables are not read before the boot.

`CustomFieldModels` answers the marked models: `of(Model)`, `byEntity(name)` and `all()` give the entity, the relation, the metadata model and the key columns. `definitionsScope()` answers the scope that owns the definitions, such as [the current tenant](../tenancy-orm/12-custom-fields.md), and undefined when there is none.

## Field types

`FIELD_TYPES` describes each type: how a value is checked, stored and compared.

| Type | Value a client sends | Metadata `Type` | Stored text | Filter operators |
| --- | --- | --- | --- | --- |
| `string` | Text, up to 255 characters unless `maxLength` says more | `string` | As sent | `eq`, `neq`, `in`, `nin`, `like`, `b-like`, `e-like`, `nlike` |
| `text` | Text of any length | `string` | As sent | `like`, `b-like`, `e-like`, `nlike` |
| `integer` | Whole number | `number` | Decimal digits | `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `between`, `notbetween`, `in`, `nin` |
| `number` | Number | `float` | Decimal text | As `integer` |
| `boolean` | `true` or `false` | `boolean` | `true` or `false` | `eq`, `neq` |
| `date` | `2026-12-19` | `string` | `2026-12-19` | `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `between`, `notbetween` |
| `datetime` | ISO 8601; without an offset it is UTC | `datetime` | The instant in UTC | As `date` |
| `enum` | One of the choices | `string` | As sent | `eq`, `neq`, `in`, `nin` |
| `multi-enum` | An array of choices | `string` | Sorted, joined with `,` | `in-set`, `nin-set` |

- Every type also has `isnull` and `notnull`.
- `string` and `text` use the options `minLength` and `maxLength`, `integer` and `number` use `min` and `max`, `enum` and `multi-enum` use `choices`. A length or range option of another type has no effect.
- `text` and `multi-enum` fields cannot be sorted. Only `string` and `text` fields can be searchable.
- The metadata types are the ones a metadata table has already, so its `Type` column needs no migration.

## Values of a row

`row.customFields()` answers the same `CustomFieldValues` object on each call. It sends no statement until you await one of its methods.

| Method | What it does |
| --- | --- |
| `load()` | Reads the definitions and the stored values. Unsaved changes stay |
| `get(key)` | The unsaved change as you set it, else the stored value, else the default. A stored `date` or `datetime` is a Luxon `DateTime` in UTC. Throws `InvalidOperation` before `load()`; an unknown key answers `undefined` |
| `toObject()` | The fields that have a value, in the form a client reads: a date as `2026-12-19`, a datetime as ISO 8601 in UTC. `undefined` before `load()` |
| `set(key, value)`, `stage(values)` | Change values until `save()`. `null` removes the value, `undefined` changes nothing |
| `validate(mode)` | Checks the changes. `'insert'` also demands each required field |
| `applyDefaults()` | Sets the default of each field that has no value. Needs `load()` |
| `save()` | Checks the changes and stores them in one transaction. Needs no `load()`; does nothing without changes |
| `persist()` | The same without the check, for code that called `validate()` |

- A change that breaks a definition throws `ValidationFailed` and nothing is written. `details` names each field as `/<key>`, and `(root)` for a key that is not defined. `null` is refused for a required field.
- After `load()`, `dehydrate()`, `dehydrateWithRelations()` and `toJSON()` answer `toObject()` under `meta`. Without it they have no `meta`.
- A row keeps the definitions it was first checked with until you call `load()`. When tenants share a model and have definitions of their own, read the row again in each tenant.
- The request and the response schema of a marked model have the property `meta`, an object with any keys.
- A change stays unsaved until the outermost transaction commits. After a rollback the same call stores it again.
- Mark the metadata relation `@Hidden()`, as in the quick start. Otherwise `dehydrateWithRelations()` answers its rows too.

## Inserting and updating a row

Stage the values, then write the row:

```ts
const customer = new Customer({ Name: 'Acme' });
customer.customFields().stage({ rating: 5 });
await customer.insert(); // the row, { rating: 5 } and the defaults of the other fields

customer.customFields().stage({ rating: 4 });
await customer.update({ Name: 'Acme Ltd' }); // a column changed: stores both

customer.customFields().stage({ rating: 3 });
await customer.customFields().save(); // no column changed, so update() would store nothing
```

`new Customer(data)`, `fill(data)` and `update(data)` stage `data.meta` themselves. `meta` is not in the type of their argument, so TypeScript takes it in a variable, such as a request body, but not in an object literal.

| Write | What happens to the custom fields |
| --- | --- |
| `insert()`, `Model.insert()` with instances, `save()` of a new row | The defaults are added, a missing required field is refused, then the row and the values are stored in one transaction |
| `update()`, `archive()`, `save()` of a row with a changed column | The unsaved changes are checked and stored with the row |
| `update()`, `save()` of a row without a changed column. `save()` of its parent, and `update()` or `sync()` of the list it is in, skip such a row too | Nothing: no hook runs. Call `customFields().save()`, which does nothing when they are stored already |
| `Model.insert()` with plain objects, `Model.update()` | Nothing: they have no row. Required fields are not checked |

- `meta` must be a plain object, or `fill()` throws `InvalidArgument`. Its keys and values are checked when the row is written. A model that is not marked drops `meta`, as any unknown key.
- Each inserted row reads the definitions with a query of its own. A row that has its key before the insert, such as a UUID, also reads its stored values.
- An update of a marked model always runs in a transaction, also without a change of a custom field.
- An insert with `InsertBehaviour.InsertOrUpdate` is checked as an insert, also when it updates a stored row. When the object has its key, the stored values count and the defaults leave them alone. Without the key, required fields must be in `meta` and the defaults replace stored values.
- Such an upsert with the key checks the stored values too. It is refused when one of them no longer fits changed `options`, also when `meta` does not name that field.
- After `insert()`, `dehydrate()` has `meta`. After `update()` it has it only when `load()` ran before: call `load()` when the reply of a PATCH is the row.
- `clone()` copies no custom fields. Do not copy them with `clone({ relations: ['Metadata'] })`: `save()` of that copy fails when a field is required or has a default. Stage the values on a plain copy:

```ts
const copy = customer.clone();
copy.customFields().stage((await customer.customFields().load()).toObject() ?? {});
await copy.insert();
```

## Filtering and sorting

`whereCustomField(field, operator, value)` and `orderByCustomField(field, order)` are methods of every select. They take a definition, not a key. `CustomFieldDefinitions` reads the definitions:

```ts
import { SortOrder } from '@spinajs/orm';

const fields = await this.Definitions.of('customers');
const rating = fields.get('rating');
if (rating !== undefined) {
  await Customer.query().whereCustomField(rating, 'gte', 4).orderByCustomField(rating, SortOrder.DESC).orderBy('Id');
}
```

| Operator | Value | Keeps a row when its value |
| --- | --- | --- |
| `eq`, `neq`, `gt`, `gte`, `lt`, `lte` | One | Is equal, is different, is above, and so on |
| `between`, `notbetween` | A list of two | Is between them or equal to one; is outside |
| `in`, `nin` | A list | Is one of them; is none of them |
| `like`, `nlike` | Text | Contains the text; does not contain it |
| `e-like`, `b-like` | Text | Begins with the text; ends with it |
| `in-set`, `nin-set` | A list of choices | Has at least one of them; has none of them |
| `isnull`, `notnull` | None | Does not exist; exists |

[Field types](#field-types) lists the operators of each type.

- A value has the form that a client sends. A `date` or `datetime` field also takes a Luxon `DateTime`. Any other value, `null` included, throws `InvalidArgument`, as an operator that the type does not take.
- `min`, `max`, `minLength` and `maxLength` do not limit the value of a condition. A choice must be one of the `choices` of the definition.
- An empty list matches no row with `in` and `in-set`, and each row that has a value with `nin` and `nin-set`.
- Numbers are compared and sorted as numbers. `%` and `_` in a text have no special meaning. The database decides whether upper and lower case are different.
- Only stored values count. A row without one matches `isnull` and no other operator, not `neq` or `nin` either. This is also true for a field whose default the row answers.
- A method of a select does not exist in a where group. `condition()` of `CustomFieldDefinitions` makes the same condition for an OR, a group or a `whereExist()` of a related model:

  ```ts
  await Customer.query().where(this.Definitions.condition(rating, 'gte', 4)).orWhere(this.Definitions.condition(color, 'eq', 'red'));
  ```

- In a query of another model than the one the field belongs to, all three throw `InvalidArgument`.
- Only a field with `sortable: true` can be sorted by; any other throws `InvalidArgument`. `filterable` does not limit `whereCustomField()`.
- A row without a value stays in a sorted result. It is first in ascending order on SQLite, MySQL and SQL Server, and last on PostgreSQL. Add `orderBy('Id')` for an order that is the same each time.
- `orderByCustomField()` joins the metadata table as `cf_<Id of the definition>`. In a `populate()` or join callback it throws `InvalidOperation`.
- Count the rows of a sorted query with `selectCount()`, which drops the order.
- `paginate()` cannot follow `orderByCustomField()`, and a `stream()` that [pages by keyset](../orm/20-streams.md) refuses the sort. Use `take()` and `skip()`.

## Changing definitions

`CustomFieldDefinitions` checks and writes definitions. It is a singleton; `await DI.resolve(CustomFieldDefinitions)`, because it has an async dependency.

| Method | What it does | Stored values |
| --- | --- | --- |
| `of(entity)` | Reads the fields by `Position`, then `Key`; refuses an entity that no model uses | Not touched |
| `define(entity, input)` | Adds a field; without a `position` it goes last | Not touched |
| `change(entity, key, change, { force })` | Changes what `change` names; a new `key` renames the field | Follow a rename. See below for a new type |
| `remove(entity, key)` | Deletes the field | Deleted |
| `condition(field, operator, value)` | Makes a condition for a query, see [Filtering and sorting](#filtering-and-sorting) | Not touched |

Errors:

| Error | When |
| --- | --- |
| `ResourceNotFound` | No model uses the entity, or the field does not exist |
| `ResourceDuplicated` | The key is taken |
| `InvalidArgument` | The definition breaks a rule; `fieldName` names the member |
| `CustomFieldValuesUnreadable`, an `InvalidOperation` | The new type cannot read the stored values |
| `OptimisticLockError` of `@spinajs/orm` | Another caller changed or removed the field since this call read it. Nothing is written; call again. `@spinajs/http` answers 409 |

[`@spinajs/custom-fields-http`](../custom-fields-http/README.md#definitions) has routes for these methods.

A definition needs a label in at least one language. An `enum` or `multi-enum` field needs 1 to 200 choices, other types take none. A minimum cannot be above its maximum. The default must be a valid value of the type.

A new type keeps the stored values when it can read them: `string` and `text` in both directions, `enum` to `string` or `text`, `integer` to `number`. Any other change is refused while values exist. `{ force: true }` deletes them.

## Definitions

The migration creates the table `custom_field_definitions` on the default connection. `Entity` and `Key` are unique together, or per tenant with [`@spinajs/tenancy-orm/custom-fields`](../tenancy-orm/12-custom-fields.md).

| Column | Type | Meaning |
| --- | --- | --- |
| `Id` | integer | Primary key |
| `Entity` | string(128) | The model the field belongs to, see [Marked models](#marked-models) |
| `Key` | string(63) | Name of the field: `a` to `z`, digits and `_`, a letter first |
| `Type` | string(16) | One of the field types |
| `Labels` | JSON text | Language code to text |
| `Options` | JSON text, nullable | `choices`, `minLength`, `maxLength`, `min`, `max` |
| `Required` | boolean | The field must have a value |
| `Default` | JSON text, nullable | Value in the form a client sends |
| `Filterable`, `Sortable`, `Searchable` | boolean | What a list may do with the field |
| `Position` | integer | Order in a form |
| `Revision` | integer | Version of the row, see [Optimistic locking](../orm/22-optimistic-locking.md) |
| `CreatedAt`, `UpdatedAt` | datetime | `UpdatedAt` is empty until the first change |

## Important behaviour

- A change and its effect on the stored values are one transaction when both tables are on the default connection. Values on another connection are written outside it.
- Values of deleted and archived rows follow a definition too, so a restored row has them. Values of rows that a query of the model does not reach for another reason stay as they are.
- Removing the value of a field that has a default makes the row answer the default again.
- New `options` are not checked against the values that exist: a value outside the new choices stays stored.
- A value that is saved while its field is renamed or removed can stay under the old key. A later rename to that key fails with `UniqueViolation`, and a later field with that key reads the old value.
- The field `color` is the metadata key `cf:color`. `storageKey('color')` returns it. Other metadata keys, such as `newsletter:opt-in`, are not custom fields.
- Choice values are lower case (`a` to `z`, digits, `_`, `-`), because some databases compare text without looking at the case.

## Related packages

- [`@spinajs/custom-fields-http`](../custom-fields-http/README.md): filter, sort and search HTTP lists by custom fields.
- [`@spinajs/orm`](../orm/README.md): models, and the metadata relation that holds the values.
- [Add custom fields to a model](../recipes/14-add-custom-fields-to-a-model.md): a recipe from the tables to a filtered list.
