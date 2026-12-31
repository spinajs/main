# `@spinajs/custom-fields`

Custom fields for ORM models: fields that an application defines at run time, not in code. Each field has a type, labels per language and rules. Definitions have a table of their own; values go to the [metadata table](../orm/15-metadata-models.md) of the model.

## Install

```sh
npm install @spinajs/custom-fields
```

Import the package before the `Orm` resolves, so its model and its migration are registered. Then run `npx spinajs migrate-up`.

## Quick start

```ts sample
import { CustomFieldDefinition } from '@spinajs/custom-fields';

/** The custom fields of the customers table, in the order a form shows them. */
export async function customerFields(): Promise<CustomFieldDefinition[]> {
  return await CustomFieldDefinition.where({ Entity: 'customers' }).orderBy('Position');
}
```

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

## Definitions

The migration creates the table `custom_field_definitions` on the default connection. `Entity` and `Key` are unique together.

| Column | Type | Meaning |
| --- | --- | --- |
| `Id` | integer | Primary key |
| `Entity` | string(128) | The model the field belongs to |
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

- The field `color` is the metadata key `cf:color`. `storageKey('color')` returns it. Other metadata keys, such as `newsletter:opt-in`, are not custom fields.
- Choice values are lower case (`a` to `z`, digits, `_`, `-`), because some databases compare text without looking at the case.

## Related packages

- [`@spinajs/orm`](../orm/README.md): models, and the metadata relation that holds the values.
