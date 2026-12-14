# Page, sort and include relations in a listing

A list endpoint needs a page size with a ceiling, a sort the client picks from a fixed set of columns, related rows on demand, and a total for the pager. `@Sort()` and `@Include()` validate the sort column and the relation names against the model, `readPage()` defaults and clamps the page, and `@KeysetQuery()` reads cursor pages for lists that grow while users scroll.

## When to use

- A table view with page numbers, a sortable header and optional detail columns.
- An infinite-scroll feed where rows are inserted between requests.

## What you need

- Packages: `@spinajs/orm-http`, `@spinajs/orm`, `@spinajs/http`
- `@Sortable()` from `@spinajs/orm` on every column a client may sort by.
- App setup as in [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md).

## Steps

1. Mark the sortable columns, and filterable ones if the listing also filters (see [Let clients filter a listing](03-let-clients-filter-a-listing.md)).

2. Take each part of the request as its own route argument, then build the query once and count on a clone of it.

   - `@Query() pagination?: PaginationDTO` reads `?pagination={"page":0,"limit":25}`; `readPage()` turns it into `{ limit, offset }`, defaulted and clamped.
   - `@Sort(Invoice, { default })` reads `?order={"column":"Total","order":"desc"}` and answers 400 for a column that is not `@Sortable()`.
   - `@Include(Invoice, [...])` reads `?include=Lines`, repeated keys or a JSON array, and answers 400 for a relation outside the list.

```ts sample
import { BaseController, BasePath, Get, Ok, Query } from '@spinajs/http';
import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, RelationName, SingleRelation, Sortable, SortOrder } from '@spinajs/orm';
import { Filter, Filterable, IFilterRequest, Include, PaginationDTO, Sort, readPage } from '@spinajs/orm-http';

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('default')
@Model('invoice_lines')
export class InvoiceLine extends ModelBase<InvoiceLine> {
  @Primary()
  public Id: number;

  public invoice_id: number;

  public Amount: number;
}

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  @Sortable()
  public Id: number;

  public customer_id: number;

  @Sortable()
  public IssuedAt: string;

  @Sortable()
  @Filterable(['gt', 'lt', 'between'])
  public Total: number;

  @Filterable(['eq', 'in'])
  public Status: string;

  @BelongsTo(Customer, 'customer_id', 'Id')
  public Customer: SingleRelation<Customer>;

  @HasMany(InvoiceLine, { foreignKey: 'invoice_id', primaryKey: 'Id' })
  public Lines: Relation<InvoiceLine, Invoice>;
}

@BasePath('invoices')
export class InvoicesController extends BaseController {
  /** GET /invoices?pagination={"page":1,"limit":25}&order={"column":"Total","order":"desc"}&include=Customer */
  @Get()
  public async list(
    @Filter(Invoice) filter: IFilterRequest,
    @Query() pagination: PaginationDTO | undefined,
    @Sort(Invoice, { default: 'IssuedAt', order: SortOrder.DESC }) sort: Sort<Invoice>,
    @Include(Invoice, ['Customer', 'Lines']) include: RelationName<Invoice>[],
  ) {
    const { limit, offset } = readPage(pagination, { defaultLimit: 25, maxLimit: 100 });

    const query = Invoice.select().filter(filter?.filters, filter?.op);

    // count before paging, on a copy: a builder runs once and count() clears its columns
    const total = await query.clone().selectCount();
    const invoices = await query.order(sort.column, sort.order).populate(include).take(limit).skip(offset);

    return new Ok({
      items: invoices.map((i) => i.dehydrateWithRelations()),
      total,
      limit,
      offset,
    });
  }
}
```

3. Try it:

```sh
curl -G localhost:3000/invoices --data-urlencode 'order={"column":"Total","order":"desc"}' --data-urlencode 'include=Lines'
# 200: 25 invoices by Total, each with its Lines
curl -G localhost:3000/invoices --data-urlencode 'order={"column":"customer_id"}'
# 400: customer_id is not @Sortable()
curl -G localhost:3000/invoices --data-urlencode 'include=Payments'
# 400: Payments is not in the @Include list
curl -G localhost:3000/invoices --data-urlencode 'pagination={"page":0,"limit":1000}'
# 200 with limit 100: readPage clamps to maxLimit
```

## How it works

- `@Sort()` reads the model's `@Sortable()` columns when the controller class is defined. A `default` that is not sortable fails the import of the controller, not a request. Per request it validates the column and order (any case) and returns `{ column, order }` with the order upper-cased.
- `@Include()` checks the names against the list you pass, typed `RelationName<Invoice>[]`, so a typo in the list does not compile. A name sent twice is kept once; no include is `[]`.
- `readPage()` turns `{ limit, page }` (zero-based `page`) or `{ limit, offset }` into `{ limit, offset }`. A missing limit takes `defaultLimit`, a larger one is clamped to `maxLimit`, and a negative or fractional value throws `InvalidArgument` (400).
- `clone()` copies the conditions, so the count covers the whole filtered set.

Details: [Pagination and ordering](../05-pagination-and-order.md).

## Variations

- **Cursor pages.** For a feed that grows while users read it, `@KeysetQuery()` reads `?limit=&after=&before=` into a `KeysetPaginationDTO` for the ORM's `paginate()`. Pages do not shift when rows are inserted, and the cost does not grow with the page number:

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Connection, CreatedAt, Model, ModelBase, Primary } from '@spinajs/orm';
import { Filter, Filterable, IFilterRequest, KeysetPaginationDTO, KeysetQuery } from '@spinajs/orm-http';
import { DateTime } from 'luxon';

@Connection('default')
@Model('activity')
export class Activity extends ModelBase<Activity> {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'in'])
  public Kind: string;

  @CreatedAt()
  public CreatedAt: DateTime;
}

@BasePath('activity')
export class ActivityController extends BaseController {
  /** GET /activity?limit=20, then GET /activity?limit=20&after=<next> */
  @Get()
  public async feed(@KeysetQuery() page: KeysetPaginationDTO, @Filter(Activity) filter: IFilterRequest) {
    // { items, next, previous }; next is null on the last page
    const result = await Activity.select().filter(filter?.filters, filter?.op).paginate({ orderBy: [['CreatedAt', 'desc']], ...page });
    return new Ok({ ...result, items: result.items.map((a) => a.dehydrate()) });
  }
}
```

- **Plain query keys.** For `?limit=25&offset=50`, take `@Query() limit?: number, @Query() offset?: number` and call `readPage({ limit, offset })`. It also accepts digit strings, as raw query values arrive.
- **A sort from an `OrderDTO`.** `readSort(order, ['Id', 'Total'], { column: 'Id' })` whitelists the column of an `OrderDTO` argument by hand, when the columns are not `@Sortable()` on a model.
- **Replaceable models.** `@Sort(User, { default: 'CreatedAt', resolve: () => AppUser })` takes the allowlist per request from the model the app actually uses.
- **Your own error.** `readPage(input, { invalid: (field, message) => { throw new MyError(field, message); } })` maps a bad value to your error type.

## Pitfalls

- `PaginationDTO` is one JSON object per query key: `?page=2&limit=25` does not fill it.
- `PaginationDTO` lets `limit: 0` through its schema. `readPage()` rejects it; reading `pagination.limit` yourself does not.
- Count before `take()` and `skip()`, and on a `clone()`. A builder runs once and memoises its result.
- `@Sort(User, ...)` on a parameter typed `Sort<Team>` compiles. Keep the two models the same.
- `paginate()` sets the order and the limit itself and refuses a query with its own `order()`, `take()` or `skip()`. Order cursor pages by `NOT NULL` columns.
- A cursor is checked, not signed. A crafted one moves the start of the page; keep access rules in the query's `where()`.

## See also

- [Pagination and ordering](../05-pagination-and-order.md)
- [Page and stream large result sets](../../orm/recipes/06-page-and-stream-large-results.md)
- [Keyset pagination](../../orm/21-keyset-pagination.md)
- [Let clients filter a listing](03-let-clients-filter-a-listing.md)
