# Search

One search box above a list: the request sends one text, and the list answers the rows where any of the columns you chose contains it. Case does not matter. `@Searchable()` marks the columns, and `readList` applies the text.

## How it works

1. `@Searchable()` on a model property adds it to `IModelDescriptor.SearchableColumns`.
2. `@Query(SEARCH_QUERY) search?: string` reads `?search=` and answers `400` for a repeated value or a text over 200 characters (`MAX_SEARCH_LENGTH`).
3. `readList(Model, { search })` trims the text. A blank one is no search.
4. The count and the page then get one bracketed condition: `( LOWER(Name) LIKE ? OR LOWER(Note) LIKE ? )`, ANDed with `options.scope` and the request's filter. An `or` filter does not widen the search. `readAggregates` takes the same `search`.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Searchable()` | Model property that is a text column of the table | none | The `search` text of a list matches this column. |

## Search a list of customers

```ts sample
import { BaseController, BasePath, Get, Ok, Query } from '@spinajs/http';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { PaginationDTO, readList, SEARCH_QUERY, Searchable } from '@spinajs/orm-http';

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @Searchable()
  public Name: string;

  @Searchable()
  public Email: string;

  public City: string;
}

@BasePath('customers')
export class CustomerController extends BaseController {
  /** GET /customers?search=acme */
  @Get()
  public async list(@Query() pagination: PaginationDTO, @Query(SEARCH_QUERY) search?: string) {
    const page = await readList(Customer, { pagination, search });
    return new Ok(page.rows, { Headers: [{ Name: 'X-Total-Count', Value: `${page.total}` }] });
  }
}
```

`?search=acme` finds the customer `ACME GmbH` and the customer with the e-mail `office@acme.io`.

## Important behaviour

- The whole text is one literal. `%` and `_` match only themselves, and the text is not split into words: `acme berlin` finds only rows with exactly that text in one column.
- With `options.columns` only the answered columns are searched, so a column that the list leaves out cannot be probed.
- Only text columns can be searched. On a number, `uuid` or JSON column the search works on SQLite and fails on PostgreSQL, which has no `lower()` for these types.
- A request can find out the value of a searchable column, also of a `@Hidden()` one: it searches for a text and sees which rows come back. Do not mark a secret.
- A package can add its own condition to the search of a model; see [Columns added by other packages](07-custom-filter-columns.md#columns-added-by-other-packages). It is ORed with the columns.
- A search over a model with no `@Searchable()` column, or with none among the answered columns, throws `InvalidArgument` (`400`), unless a package adds such a condition.
- Case is ignored on every database, accents are not. SQLite folds only `A` to `Z`, and rare letters (Turkish `İ`, German `ß`) can disagree between JavaScript and the database. To ignore accents, mark a folded copy of the column; see [Search text regardless of case and accents](../orm/33-database-differences.md#search-text-regardless-of-case-and-accents).
- `LIKE '%text%'` reads every row that the scope and the filter leave: no ordinary index serves it.
- A filter-only property, which has no column in the table, cannot be searched: the statement fails in the database. Give it a [custom filter column](07-custom-filter-columns.md) instead.

## Related

- [Lists and includes](12-lists-and-includes.md): `readList` and its other options.
- [Filtering](03-filtering.md): conditions on single columns.
