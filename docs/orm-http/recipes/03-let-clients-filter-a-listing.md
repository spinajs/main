# Let clients filter a listing

A list screen needs "title contains", "price between", "author is" and combinations of them. Writing one query parameter per condition does not scale, and passing client input to `where()` opens every column. Declare on the model which columns a client may filter and with which operators; `@Filter()` validates the request against that list, and `.filter()` turns it into one `WHERE` group.

## When to use

- A listing or search endpoint where clients combine conditions freely.
- Filters must stay within columns and operators you chose, with typed values.
- A filter on a related model's column, such as books by author name.

## What you need

- Packages: `@spinajs/orm-http`, `@spinajs/orm`, `@spinajs/http`
- App setup as in [Build create, read, update and delete routes for a model](01-build-crud-routes-for-a-model.md); `OrmHttpBootstrapper` must have run for `.filter()` to find the model's columns.

## Steps

1. Mark the filterable columns on the models.

   - `@Filterable([...])` opens a column with the listed operators only.
   - `value` gives the JSON schema of one filter value when the column type does not say enough.
   - `@Filterable(Author)` on the relation copies the author's filterable columns as `Author.Name`.
   - A property with no table column and a `query` function becomes a virtual filter: here `Search` looks in two columns at once.

2. Take the filter with `@Filter(Book)` and apply it with `.filter()`. Your own conditions stay outside the client's group, so a client cannot widen them.

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { BelongsTo, Connection, LikeLiteral, Model, ModelBase, Primary, SingleRelation, SqlOperator, WhereFunction } from '@spinajs/orm';
import { Filter, Filterable, IFilterRequest } from '@spinajs/orm-http';

@Connection('default')
@Model('authors')
export class Author extends ModelBase<Author> {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'like'])
  public Name: string;
}

@Connection('default')
@Model('books')
export class Book extends ModelBase<Book> {
  @Primary()
  public Id: number;

  public author_id: number;

  public Published: boolean;

  @Filterable(['eq', 'like', 'e-like'])
  public Title: string;

  public Subtitle: string;

  @Filterable(['eq', 'gt', 'lt', 'between'])
  public Price: number;

  @Filterable({ operators: ['eq', 'in'], value: { type: 'string', enum: ['paperback', 'hardcover', 'ebook'] } })
  public Format: string;

  @Filterable(['isnull', 'notnull'])
  public DiscontinuedAt: string;

  @BelongsTo(Author, 'author_id', 'Id')
  @Filterable(Author)
  public Author: SingleRelation<Author>;

  /** Not a column: searches title and subtitle as one field. */
  @Filterable(['like'], (_operator, value): WhereFunction<unknown> => {
    const pattern = LikeLiteral.contains(String(value));
    return function () {
      this.where(function () {
        this.where('Title', SqlOperator.LIKE, pattern).orWhere('Subtitle', SqlOperator.LIKE, pattern);
      });
    };
  })
  public Search: string;
}

@BasePath('books')
export class BooksController extends BaseController {
  /** GET /books?filter={"filters":[{"Column":"Price","Operator":"lt","Value":30}]} */
  @Get()
  public async list(@Filter(Book) filter: IFilterRequest) {
    const books = await Book.select()
      .where('Published', true)
      .filter(filter?.filters, filter?.op)
      .orderBy('Title')
      .take(50);

    return new Ok(books.map((b) => b.dehydrateWithRelations()));
  }
}
```

3. Send filters as one JSON object in the `filter` query parameter (url-encoded on the wire). Groups nest, and `op` is `and` (the default) or `or`:

```json
{
  "op": "and",
  "filters": [
    { "Column": "Author.Name", "Operator": "eq", "Value": "Ursula K. Le Guin" },
    { "Column": "Price", "Operator": "between", "Value": [10, 30] },
    { "op": "or", "filters": [
      { "Column": "Format", "Operator": "eq", "Value": "ebook" },
      { "Column": "Search", "Operator": "like", "Value": "earthsea" }
    ] }
  ]
}
```

The query keeps `Published = true` and ANDs the author name, the price range and the `or` group onto it. `Author` is populated in the result.

Requests the schema refuses with 400 before any query runs:

```text
{ "filters": [{ "Column": "Published", "Operator": "eq", "Value": false }] }
{ "filters": [{ "Column": "Price", "Operator": "like", "Value": "1" }] }
{ "filters": [{ "Column": "Format", "Operator": "eq", "Value": "audiobook" }] }
{ "filters": [{ "Column": "Price", "Operator": "between", "Value": [10] }] }
```

`Published` is not filterable, `like` is not allowed on `Price`, `audiobook` is not in the `Format` enum, and `between` needs two values.

## How it works

- `@Filterable` stores `{ operators, query, value }` per column on the model descriptor. When the ORM resolves, `OrmHttpBootstrapper` adds the `filterColumns()` and `filterSchema()` statics.
- `@Filter(Book)` reads `req.query.filter` (then `req.body.filter`), parses the JSON and validates it against `Book.filterSchema()`. Each value is checked and coerced against its own column and operator: `"30"` for the numeric `Price` reaches the query as `30`. An absent filter is `undefined`.
- `.filter(filters, op)` wraps every condition in one bracketed `andWhere` group, so your `where('Published', true)` holds whatever the client sends.
- A relation column ANDed with the rest is applied on the query and populates the relation. Under an `or` with other entries it becomes an `EXISTS` subquery and populates nothing.
- `like`, `b-like` and `e-like` match the value literally: a client's `%` or `_` matches only itself.

Details: [Filtering](../03-filtering.md), [Custom filter columns](../07-custom-filter-columns.md).

## Variations

- **A narrower public endpoint.** Pass a column list instead of the model, and the same list to `.filter()`, so validation and application agree:

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Filter, Filterable, IColumnFilter, IFilterRequest } from '@spinajs/orm-http';

@Connection('default')
@Model('books')
export class Book extends ModelBase<Book> {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'like'])
  public Title: string;

  @Filterable(['eq', 'gt', 'lt'])
  public Price: number;
}

const STOREFRONT_FILTERS: IColumnFilter<Book>[] = [{ column: 'Title', operators: ['like'] }];

@BasePath('storefront/books')
export class StorefrontController extends BaseController {
  @Get()
  public async list(@Filter(STOREFRONT_FILTERS) filter: IFilterRequest) {
    const books = await Book.select().filter(filter?.filters, filter?.op, STOREFRONT_FILTERS).take(20);
    return new Ok(books.map((b) => b.dehydrate()));
  }
}
```

- **Filter populated children.** Inside `populate('Reviews', function () { this.filter(filter?.filters, filter?.op); })` with `@Filter(Review)`, the client filters the related rows, not the parents.
- **Your own groups.** `.filter()` also takes entries you build in code, such as `{ op: FilterableLogicalOperators.Or, filters: [...] }`. Calls chain, each one its own bracketed group.
- **A filter UI.** `Book.filterColumns()` and `Book.filterSchema()` describe what a client may send; `@spinajs/http-swagger` documents `@Filter` parameters from the same declarations.
- **Totals and pages.** Combine with [Page, sort and include relations in a listing](04-page-sort-and-include-a-listing.md).

## Pitfalls

- Do not parse the filter yourself from `@Query()` and hand it to `.filter()`: invalid JSON becomes a 500 and the value schema never runs. `.filter()` checks columns and operators but not value types.
- In a custom `query`, the operator is the client's word (`eq`, `like`), not SQL. Translate it, and wrap the conditions in one `this.where(function () { ... })` so an `orWhere` does not leak out.
- A `null` value is refused over `@Filter()`, even when the column is nullable. Use `isnull` / `notnull`.
- `like` on an unindexed text column scans the table. Keep the operator lists short.
- More than 100 top-level entries answer 400.

## See also

- [Filtering](../03-filtering.md)
- [Custom filter columns](../07-custom-filter-columns.md)
- [Query builder](../../orm/05-query-builder.md)
- [Reuse query conditions with scopes and extensions](../../orm/recipes/07-reuse-query-conditions.md)
