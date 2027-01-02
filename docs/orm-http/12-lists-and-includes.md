# Lists and includes

A list endpoint answers one page of rows and the number of rows the request matches. `readList` does both in SQL from the arguments `@Filter`, `@Query` and `@Include` hand the handler, and `listReply` turns its answer into the reply of the route. `readAggregates` answers the totals of the same rows, on a route of its own. `@Includable` decides which relations a request may load with the rows.

## Quick start

Return `listReply(Model, request)` and mark the route `@Paged()`:

```ts sample
import { BaseController, BasePath, Get, Paged, Query } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Filter, Filterable, IFilterRequest, listReply, PaginationDTO } from '@spinajs/orm-http';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'in'])
  public Status: string;
}

@BasePath('orders')
export class OrderController extends BaseController {
  @Get('/')
  @Paged()
  public list(@Query() pagination?: PaginationDTO, @Filter(Order) filter?: IFilterRequest) {
    return listReply(Order, { pagination, filter });
  }
}
```

```http
GET /orders?pagination={"limit":2,"page":1}

HTTP/1.1 200 OK
X-Total-Count: 5
Content-Range: items 2-3/5
Link: </orders?pagination=…>; rel="next", …
Vary: Accept

[{ "Id": 3, "Status": "open" }, { "Id": 4, "Status": "open" }]
```

With one more argument the same route sends the list as a CSV file: see [Exports](14-exports.md).

## How it works

1. `@Includable()` on a relation property adds it to `IModelDescriptor.IncludableRelations`.
2. `@Include(Model)` records a route parameter of type `'IncludeModelRouteArg'`. It reads `req.query[<argument name>]`, then the body's `<argument name>`, then `req.query[_<argument name>]`, and answers the relation names through `readInclude`, each checked against the model's `@Includable` relations. An absent value is `[]`.
3. `readList(model, request, options)` builds a filtered builder for each of its two statements:
   1. the count of the filtered rows;
   2. unless `pagination.limit` is `0`, one page of rows, sorted by `readSorting` over `model.sortableColumns()` (under `columns`, the answered ones) and the fallback column, with the fallback sort after the requested ones, the relations of `include` populated.
4. It answers `{ rows, total, offset, limit }`: `offset` and `limit` are the page that was applied, after the default and `maxLimit`. Both are `0` for a request with `limit: 0`.

## Decorators

| Decorator | Applies to | Arguments | Effect |
| --- | --- | --- | --- |
| `@Includable()` | Model relation property | none | A request may load the relation through `include`. |
| `@Include(Model)` | Route method parameter | a model class | The checked relation names of the request value named like the argument (`?include=` for an argument `include`), `[]` when absent. With a list of relations, `@Include(Model, relations)` is the typed form; see [Pagination and ordering](05-pagination-and-order.md#typed-sort-and-include). |

`readInclude(input, includable, options?)` accepts `"A,B"`, `'["A","B"]'` or a list of names. Repeats are dropped. A name outside `includable`, a value that is no text or list of text, or more than 16 names (`MAX_INCLUDES`) goes to `invalid` (default: `InvalidArgument`, `400`), and the message names the allowed relations.

`@FromModel` keeps its behaviour for a model with no `@Includable` relation: `?include=` populates any relation named. Once the model marks at least one relation `@Includable`, `@FromModel` populates only those and answers `400` for any other.

The names are compared exactly. `populate()` alone matches a relation name in any case and takes a nested path such as `Customer.Address`; once a model restricts its relations, `customer` and `Customer.Address` are refused with `400` like any other name outside the list.

## listReply

`listReply(model, request, options?)` reads the page with `readList` and answers it as [`PagedOk`](../http/10-responses.md#list-replies): the rows as an array, the paging data in headers. It takes the request and the options of `readList` and adds:

| Argument | Field | Meaning |
| --- | --- | --- |
| `request` | `export` | The value of an `@ExportRequest()` argument. When it is set, the reply is every matching row as a file; see [Exports](14-exports.md). |
| `options` | `links` | Which query parameters the `Link` header writes, an `IPageLinks` such as `offsetLinks()`. Default `jsonPageLinks()`, the `pagination` value that `PaginationDTO` reads. `null` sends no `Link`. |
| | `filename` | Name of the exported file, without extension. Default: the name of the model. |

Call `readList` yourself when the reply needs more than the rows, or when no HTTP reply is made.

## readList

| Argument | Field | Meaning |
| --- | --- | --- |
| `request` | `filter` | `IFilterRequest`, as `@Filter` hands it. |
| | `search` | One text matched, case ignored, against the model's `@Searchable()` columns; see [Search](13-search.md). |
| | `pagination` | `{ limit, page }` or `{ limit, offset }`, read with `readPage`; `limit: 0` answers no rows, for a request that wants the total alone. |
| | `sorting` | `{ by }`, as `SortingDTO` carries it, read with `readSorting`. |
| | `include` | Relation names already checked, as `@Include` hands them. |
| `options` | `defaultLimit`, `maxLimit`, `invalid` | As for `readPage`. |
| | `fallbackSort` | The sort added after the requested ones unless they name its column; default the first primary key column, ascending. The primary key columns not sorted by yet come after it. A model without a primary key needs one, on a unique column: without it, a request for rows throws `InvalidOption`. |
| | `scope`, `columns`, `signal` | See [Scope, projection and cancellation](#scope-projection-and-cancellation). |

## readAggregates

`readAggregates(model, { filter?, search?, aggregate }, options?)` answers the aggregates of the rows that `readList` counts for the same `filter`, `search`, `scope` and `columns`, as plain rows. It takes the options `scope`, `columns` and `signal`. [Aggregates](11-aggregates.md#totals-next-to-a-list) shows the route.

## Scope, projection and cancellation

`readList` and `readAggregates` take three options for a caller that wraps it, such as a query service that applies row security:

| Option | Type | Effect |
| --- | --- | --- |
| `scope` | `(query: SelectQueryBuilder) => unknown` | Runs on each statement (the count and the page, or the aggregates), before the request's search and filter. What it adds becomes one bracketed condition ANDed with them, so `total`, `rows` and the aggregates all describe the scoped rows, and an `or` in the request cannot widen them. It runs synchronously: a scope that returns a promise, such as an `async` function, throws `InvalidOption` before any statement runs. Returning the builder, as `(query) => query.where(...)` does, is fine. |
| `columns` | `readonly string[]` | The only columns `rows` answer, plus the primary key. A request that filters (at any depth), sorts, groups or measures by another column is refused with a `400` naming it, so a hidden column cannot be probed. `search` matches the answered columns only. A `fallbackSort` on another column is a mistake in the route: a request for rows throws `InvalidOption` before any statement runs. The default fallback, the primary key, is always answered. |
| `signal` | `AbortSignal` | Checked before each statement; an aborted signal rejects with `CanceledException` from `@spinajs/util`, its `cause` the signal's reason. |

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Filterable, IListRequest, readList } from '@spinajs/orm-http';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public TenantId: number;

  @Filterable(['eq'])
  public Status: string;

  @Filterable(['gt', 'lt'])
  public Amount: number;
}

export async function listOrders(request: IListRequest, tenantId: number) {
  return readList(Order, request, {
    scope: (query) => {
      query.where('TenantId', tenantId);
    },
    columns: ['Status', 'Amount'],
    signal: AbortSignal.timeout(5_000),
    maxLimit: 1000,
  });
}
```

With `@spinajs/authz-orm`, the scope can carry row security. `.accessible()` marks the builder; the access plan is made when each statement runs, for the principal of the current request:

```ts
await readList(Order, request, { scope: (query) => query.accessible('order.read') });
```

The rows keep the field set that `.withFields()`, or `.accessible()` on a route with `fields: 'filter-rows'`, gives each of them. The field filter of `@Access` then limits every row of the page, or of an [export](14-exports.md), to its own fields.

### Limits

- The ORM cannot cancel a statement or give it a timeout, so after an abort the statement in flight runs to its end and the next one does not start. On PostgreSQL a connection-wide `statement_timeout` can be set through `PGOPTIONS` (for example `-c statement_timeout=5000`), which the driver passes on with its connection options; on MSSQL the connection option `RequestTimeout` (milliseconds) bounds every request. There is no timeout per query.
- `include` cannot be combined with `columns`: a relation answers columns of another model that the projection does not govern. Run two lists if you need both.
- `columns` names columns of the model's table. A relation path (`Customer.Name`) or a filter-only column cannot be listed, so a projection refuses filters on them. A name that is no column throws `InvalidOption`.
- `scope` runs once per statement: twice for a list, once for its aggregates. Keep it free of side effects.
- `scope` restricts the rows of the listed model only; it is not applied to the relations `include` loads. An included relation answers every related row the listed rows point at, unless something outside `readList` restricts that relation's queries. Mark a relation `@Includable` only when every reader of the listed rows may see all of its related rows; otherwise leave it out and load it with a list of its own, under its own scope.
- Every statement is built before the first one runs, and every refusal of the request is made then. A mistake in the route's own setup, such as a `fallbackSort` column or a `@Sortable()` property that is no column of the table, can surface only when the page statement compiles, after the count has run.
- Columns that [another package adds](07-custom-filter-columns.md#columns-added-by-other-packages) to the model can be filtered, searched and sorted by, and that package may add keys to the rows. Under `columns` none of this applies: a request that filters or sorts by such a column is refused.
- `readList` does not validate the filter against the model's schema; that is `@Filter`'s job, and it is where the group depth is bounded.

## Typed responses

`listRowsSchema(id, row)` is the JSON schema of a reply that is an array of rows. Declare a class per model with it and name the class in `@returns`, so the OpenAPI document types the rows. `listReply` answers such an array.

```ts sample
import { BaseController, BasePath, Get, Paged, Query } from '@spinajs/http';
import { BelongsTo, Connection, Model, ModelBase, Primary, SingleRelation, Sortable } from '@spinajs/orm';
import { Schema } from '@spinajs/validation';
import {
  Filter,
  Filterable,
  IFilterRequest,
  Include,
  Includable,
  PaginationDTO,
  SortingDTO,
  listReply,
  listRowsSchema,
} from '@spinajs/orm-http';

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  @Sortable()
  public Id: number;

  public CustomerId: number;

  @Sortable()
  @Filterable(['eq', 'in'])
  public Status: string;

  @Sortable()
  @Filterable(['gt', 'lt'])
  public Amount: number;

  @Includable()
  @BelongsTo(Customer, 'CustomerId')
  public Customer: SingleRelation<Customer>;
}

@Schema({ $id: 'shop.OrderRow', type: 'object', properties: { Id: { type: 'integer' }, Status: { type: 'string' }, Amount: { type: 'number' } } })
export class OrderRow {}

@Schema(listRowsSchema('shop.OrderList', { $ref: 'shop.OrderRow' }))
export class OrderListDto {}

@BasePath('orders')
export class OrderController extends BaseController {
  /**
   * List orders
   * @returns {OrderListDto} One page of rows
   */
  @Get()
  @Paged()
  public list(
    @Filter(Order) filter: IFilterRequest,
    @Query() pagination: PaginationDTO,
    @Query() sorting: SortingDTO,
    @Include(Order) include: string[],
  ) {
    return listReply(Order, { filter, pagination, sorting, include }, { maxLimit: 200 });
  }
}
```

```
GET /orders?pagination={"limit":2}&sorting={"by":[{"column":"Amount","order":"DESC"}]}
X-Total-Count: 5
→ [ { "Id": 5, … }, { "Id": 2, … } ]
```

## Important behaviour

- The fallback sort (default: the first primary key column, ascending) comes after the requested sorts unless they name its column, and the primary key columns not sorted by yet come last. So rows that tie on the other columns keep one order across pages. For a model without a primary key, a request for rows without `fallbackSort` throws `InvalidOption` before any statement runs.
- A request may sort by the fallback column even when it is not `@Sortable()`.
- `total` counts every row the filter and the search match, before paging.

## Related

- [Filtering](03-filtering.md), [Pagination and ordering](05-pagination-and-order.md), [Aggregates](11-aggregates.md): the parts `readList` combines.
- [Search](13-search.md): one text over several columns of the list.
- [Exports](14-exports.md): every matching row of the list as a file.
- [Route arguments](02-route-args.md): `@FromModel` and its `include`.
