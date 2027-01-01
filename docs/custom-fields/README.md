# `@spinajs/custom-fields`

Custom fields for ORM models: fields that an application defines at run time, not in code. Each field has a type, labels per language and rules. Definitions have a table of their own; values go to the [metadata table](../orm/15-metadata-models.md) of the model.

## Install

```sh
npm install @spinajs/custom-fields
```

Import the package before the `Orm` resolves, so its model and its migration are registered. Then run `npx spinajs migrate-up`.

## Quick start

Mark a model that has a metadata relation, then define its fields.

```ts sample
import { CustomFieldDefinitions, CustomFields } from '@spinajs/custom-fields';
import { Autoinject, Injectable } from '@spinajs/di';
import { Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('customers_metadata')
export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
  @Hidden()
  public customer_id: number;
}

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
}
```

## Marked models

| Option of `@CustomFields()` | Default | Meaning |
| --- | --- | --- |
| `relation` | `Metadata` | The `MetadataRelation` that holds the values |
| `entity` | The table name | Names the model in the definitions |

- For a model of another package call `registerCustomFields(User)` before the application boots. After the boot both refuse.
- Custom fields are answered under the property `meta`, so a marked model has no column and no relation of that name.
- The relation is a `@HasMany` of a `MetadataModel` whose table has the columns `Key`, `Type` and `Value`, and it is the only one to that metadata model.
- Two models cannot share an entity. A subclass of a marked model uses the fields of its base.
- A mark that breaks a rule about the table or the relation is refused at the first use of `CustomFieldModels`, because the tables are not read before the boot.

`CustomFieldModels` answers the marked models: `of(Model)`, `byEntity(name)` and `all()` give the entity, the relation, the metadata model and the key columns.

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
| `datetime` | ISO 8601 with an offset | `datetime` | The instant in UTC | As `date` |
| `enum` | One of the choices | `string` | As sent | `eq`, `neq`, `in`, `nin` |
| `multi-enum` | An array of choices | `string` | Sorted, joined with `,` | `in-set`, `nin-set` |

- Every type also has `isnull` and `notnull`.
- `string` and `text` use the options `minLength` and `maxLength`, `integer` and `number` use `min` and `max`, `enum` and `multi-enum` use `choices`. A length or range option of another type has no effect.
- `text` and `multi-enum` fields cannot be sorted. Only `string` and `text` fields can be searchable.
- The metadata types are the ones a metadata table has already, so its `Type` column needs no migration.

## Changing definitions

`CustomFieldDefinitions` checks and writes definitions. It is a singleton; `await DI.resolve(CustomFieldDefinitions)`, because it has an async dependency.

| Method | What it does | Stored values |
| --- | --- | --- |
| `of(entity)` | Reads the fields by `Position`, then `Key` | Not touched |
| `define(entity, input)` | Adds a field; without a `position` it goes last | Not touched |
| `change(entity, key, change, { force })` | Changes what `change` names; a new `key` renames the field | Follow a rename. See below for a new type |
| `remove(entity, key)` | Deletes the field | Deleted |

Errors:

| Error | When |
| --- | --- |
| `ResourceNotFound` | No model uses the entity, or the field does not exist |
| `ResourceDuplicated` | The key is taken |
| `InvalidArgument` | The definition breaks a rule; `fieldName` names the member |
| `InvalidOperation` | The new type cannot read the stored values |
| `OptimisticLockError` of `@spinajs/orm` | Another caller changed or removed the field since this call read it. Nothing is written; call again. `@spinajs/http` answers 409 |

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
- New `options` are not checked against the values that exist: a value outside the new choices stays stored.
- A value that is saved while its field is renamed or removed can stay under the old key. A later rename to that key fails with `UniqueViolation`, and a later field with that key reads the old value.
- The field `color` is the metadata key `cf:color`. `storageKey('color')` returns it. Other metadata keys, such as `newsletter:opt-in`, are not custom fields.
- Choice values are lower case (`a` to `z`, digits, `_`, `-`), because some databases compare text without looking at the case.

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, and the metadata relation that holds the values.
