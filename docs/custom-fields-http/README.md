# `@spinajs/custom-fields-http`

The [custom fields](../custom-fields/README.md) of a model over HTTP:

- **Lists.** When an app lists such a model with `readList()` of [`@spinajs/orm-http`](../orm-http/README.md), a client can filter, sort and search by its custom fields, and reads them in each row.
- **[Definitions](#definitions).** The routes under `/custom-fields` read and change the definitions, for a form, the columns of a table or an admin page.

## Install

```sh
npm install @spinajs/custom-fields-http
```

Import the package once, before the first request. The definitions need the table of [`@spinajs/custom-fields`](../custom-fields/README.md#install), so run its migration. That is enough for the lists.

The configuration of the package adds the [definitions routes](#definitions) to the app and declares their two permissions. To use them, the app also needs a way to sign callers in, and has to import [`@spinajs/authz-http`](../authz-http/README.md) before the HTTP server resolves:

```ts
import '@spinajs/authz-http';
```

`npm` installs that package with this one, but without the import its middleware is not mounted and the routes answer 401 to everybody, signed in or not. The lists work as before.

## Quick start

Mark the model with `@CustomFields()`, then list it. The route names nothing of its custom fields:

```ts sample
import { CustomFields } from '@spinajs/custom-fields';
import type { CustomFieldsRow } from '@spinajs/custom-fields';
import '@spinajs/custom-fields-http';
import { BaseController, BasePath, Get, Ok, Query } from '@spinajs/http';
import { Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Model, ModelBase, Primary } from '@spinajs/orm';
import { Filter, IFilterRequest, PaginationDTO, SEARCH_QUERY, SortingDTO, readList } from '@spinajs/orm-http';

@Connection('default')
@Model('customers_metadata')
export class CustomerMetadata extends MetadataModel<CustomerMetadata> {
  @Hidden()
  public customer_id: number;
}

export interface Customer extends CustomFieldsRow {}

@CustomFields()
@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  @Hidden()
  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, Customer>;
}

@BasePath('customers')
export class Customers extends BaseController {
  @Get('/')
  public async list(@Filter(Customer) filter: IFilterRequest, @Query() sorting: SortingDTO, @Query() pagination: PaginationDTO, @Query(SEARCH_QUERY) search?: string) {
    return new Ok(await readList(Customer, { filter, search, sorting, pagination }));
  }
}
```

With a field `rating` that is `filterable` and `sortable`, this request answers the customers rated 4 or more, the best first:

```
GET /customers?filter={"filters":[{"Column":"meta.rating","Operator":"gte","Value":4}]}&sorting={"by":[{"column":"meta.rating","order":"DESC"}]}
```

```json
{ "rows": [{ "Id": 3, "Name": "cord", "meta": { "rating": 5 } }], "total": 1, "offset": 0, "limit": 50 }
```

## Columns

The definition of a field decides what a client can do with it. The name of the column is `meta.<key>`.

| Member of the definition | In the list |
| --- | --- |
| `filterable: true` | A filter can name `meta.<key>`. The operators are those of the [field type](../custom-fields/README.md#field-types), `isnull` and `notnull` included |
| `sortable: true` | `sorting.by` can name `meta.<key>` |
| `searchable: true` | The `search` text of the list matches the value, next to the `@Searchable()` columns of the model. It adds no filter |
| None of them | The rows answer the value; a filter or a sort on it is refused with 400 |

- A new or changed definition applies to the next request.
- A value has the form that a client sends: `"2026-12-19"` for a `date`, a list for `between`, `in` and `in-set`. The request schema of `@Filter` does not know the field types, so `readList()` refuses a wrong value, with 400.
- `search` does not look at upper and lower case, and `%` and `_` have no special meaning.
- [Filtering and sorting](../custom-fields/README.md#filtering-and-sorting) has the meaning of each operator, and where rows without a value are sorted.

## Rows

Each row has `meta` with the fields that have a value, as `dehydrate()` of a row with [loaded values](../custom-fields/README.md#quick-start) answers them: a date as text, the default of a field that has no stored value. A row without values has an empty `meta`. All fields of the model are answered, also those that are not filterable.

A filter and a search see stored values only. A row that answers a default does not match a filter on it.

## Definitions

`:entity` is the name of the model in the definitions, by default its table name, see [Marked models](../custom-fields/README.md#marked-models).

| Route | Permission | Body | Answer |
| --- | --- | --- | --- |
| `GET /custom-fields/:entity` | `custom-fields.definition:read` | | The fields by position |
| `POST /custom-fields/:entity` | `custom-fields.definition:write` | The new field: `key`, `type` and `labels`, and any other member | The field |
| `PATCH /custom-fields/:entity/:key` | `custom-fields.definition:write` | The members to change; a new `key` renames the field. `force: true` deletes values that a new `type` cannot read | The field |
| `DELETE /custom-fields/:entity/:key` | `custom-fields.definition:write` | | Nothing. The values of the field are deleted too |

The members of a body are those of `define()` and `change()` in [Changing definitions](../custom-fields/README.md#changing-definitions):

```json
{
  "key": "color",
  "type": "enum",
  "labels": { "en": "Color", "pl": "Kolor" },
  "options": { "choices": [{ "value": "red", "labels": { "en": "Red", "pl": "Czerwony" } }] },
  "filterable": true
}
```

The answer for a request in Polish:

```json
{
  "key": "color",
  "type": "enum",
  "label": "Kolor",
  "labels": { "en": "Color", "pl": "Kolor" },
  "choices": [{ "value": "red", "label": "Czerwony" }],
  "options": { "choices": [{ "value": "red", "labels": { "en": "Red", "pl": "Czerwony" } }] },
  "required": false,
  "default": null,
  "filterable": true,
  "sortable": false,
  "searchable": false,
  "position": 1,
  "column": "meta.color",
  "operators": ["eq", "neq", "in", "nin", "isnull", "notnull"]
}
```

- `label` is the text in the language of the request, else in `intl.defaultLocale`, else the first one. Import [`@spinajs/intl-http`](../intl-http/README.md) to let a request name its language; without it every answer uses `intl.defaultLocale`. The language must be the same as in `labels`: `pl-PL` does not find `pl`.
- `column` and `operators` are what a filter of a [list](#columns) takes. `operators` is empty when the field is not filterable.
- A client can change the answer and send it back with `PATCH`. That is why a body may have members that are no part of a definition, such as `label` and `column`. They are ignored, and a misspelled member is too.
- A change of `options` replaces all of them, so send back the members to keep. `choices` of the answer is for showing them; the labels to change are in `options.choices`.
- `ICustomFieldDefinitionView` is the type of the answer.

| Status | When |
| --- | --- |
| 400 | The body is no valid definition |
| 401 | Nobody is signed in |
| 403 | The caller does not have the permission, or a page of another site sent the change |
| 404 | No model uses the entity, or the field does not exist |
| 409 | The key is taken, or another request changed the field. With the `code` `custom-fields.values-unreadable`: the new type cannot read the stored values; ask the user, then send `force: true` |

### Permissions

Give a role `custom-fields.definition:read` or `custom-fields.definition:write`, or both with `custom-fields.definition:*`. Every form and table that shows custom fields needs `read`.

Both permissions are checked where the definitions belong:

| The definitions | The request | Checked at | A role that is held at one tenant |
| --- | --- | --- | --- |
| One set for the whole app, also in an app with tenants | Any | `$global` | Gets 403, in its own tenant too: it would change the fields of every tenant |
| [Per tenant](../tenancy-orm/12-custom-fields.md) | Inside a tenant | The tenant | Passes in that tenant, gets 403 in every other |
| Per tenant | Without a tenant | `$global` | Gets 403 |

- A role that is held globally passes every check. With definitions per tenant, its request then still needs a tenant: without one it fails with `TenantRequired`.
- With definitions per tenant, list [`TenantMiddleware`](../tenancy-http/02-tenant-middleware.md) in `http.routes.middlewares`, because an app cannot decorate this controller. [The roles of a tenant](../tenancy-orm/12-custom-fields.md#who-manages-the-fields-of-a-tenant) shows the configuration of the roles.
- A [conditional grant](../authz-http/01-protecting-routes.md#conditional-allows) gets 403 at `$global`. At a tenant it gets 403 too, unless a resource adapter of the app serves the type `tenant`: the condition is then checked on the row of that tenant.
- A role cannot be limited to the fields of one model. An app that needs more writes a controller of its own on `CustomFieldDefinitions`. `definitionsScope()` of `CustomFieldModels` answers the scope to check at; when it is undefined, check at `$global`.

## Important behaviour

- The routes are added when the package is installed, also in an app that uses only the lists. They never answer without a permission. The same is true of the routes of `@spinajs/authz-http`, such as `GET /user/access`, because this package depends on it.
- The columns exist in `readList()` and `readAggregates()`. An aggregate can filter and search by a custom field, but not group or measure by one.
- A route that builds its own query passes the columns itself, see [Columns added by other packages](../orm-http/07-custom-filter-columns.md#columns-added-by-other-packages).
- A list with the option `columns` offers none of these columns and answers no `meta`.
- The rows of an included relation have no `meta`.
- The values are found by the primary key in the row, so a list of a model whose key is `@Hidden()` answers no `meta`. Filters, sorts and search work.
- Each use of the columns reads the definitions with one query: `@Filter` once and `readList()` once. A page that has rows costs one more query, for the values of all its rows.
- With `fields: 'filter'` of [`@spinajs/authz-http`](../authz-http/06-field-filters.md) the path of a field is `rows.meta.<key>` in the answer of `readList()`. In a route that answers the array of rows it is `meta.<key>`.
- That filter removes values from the answer, not from the filters, sorts and search of the request. A field that some callers may not read must not be `filterable`, `sortable` or `searchable`, or the list names its `columns`.
- The OpenAPI document does not list the columns.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Columns of the custom fields | `ListColumnSource` of `@spinajs/orm-http`, all registrations, singletons | `CustomFieldListColumns` | Other sources add columns next to it | Register a class of your own, see [Columns added by other packages](../orm-http/07-custom-filter-columns.md#columns-added-by-other-packages) |

## Related packages

- [`@spinajs/custom-fields`](../custom-fields/README.md): the field types, the definitions, and the values of one row.
- [`@spinajs/orm-http`](../orm-http/README.md): `readList()`, `@Filter` and the format of a list request.
- [`@spinajs/authz-http`](../authz-http/README.md): who the caller is, and the check of a permission.
- [`@spinajs/intl-http`](../intl-http/README.md): the language of a request.
- [Add custom fields to a model](../recipes/14-add-custom-fields-to-a-model.md): a recipe with the tables, the routes and the list.
