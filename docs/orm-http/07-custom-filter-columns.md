# Custom filter columns

A filter column can carry its own SQL: `IColumnFilter.query` receives the client's operator and value and returns a `WhereFunction`. Use it for computed columns, searches across several columns, subqueries and relation lookups. Column sets can also live outside the model, for models you cannot or do not want to decorate.

## How it works

1. Declare the column with `@Filterable(operators, queryFunc)` on the model, or as `{ column, operators, query }` in an `IColumnFilter[]` list.
2. The schema still limits the column to `operators`. The query function never sees an operator outside that list. It takes any string, number, boolean, array or `null` as `Value`, for every operator, unless the column declares a `value` schema; then `Value` is checked by operator as for a plain column (see [Value schema](03-filtering.md#value-schema)).
3. `SelectQueryBuilder.filter()` checks the column and operator as for any column. An operator that takes a value and gets none (no `Value` in the entry) is refused with `InvalidArgument` (`Operator 'neq' for column 'Role' requires a value, got: undefined`, code `VALUE_REQUIRED`, a `400`) before the query function runs, as for a plain column. `isnull`, `notnull`, `exists`, `n-exists`, `empty` and `nempty` take no value and are not checked.
4. It calls `query(operator, value)` and invokes the returned `WhereFunction` with the current group builder as `this`.
5. The built-in operator and the rest of its value check are skipped: the function owns both.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Filterable(operators, queryFunc, isAggregate?)` | Model property | `queryFunc: (operator: FilterableOperators, value: any) => WhereFunction<unknown>`, or `null` to keep the built-in SQL | The column is filtered by `queryFunc`. A property with no column gets a virtual one. |
| `@Filterable({ operators, query, aggregate?, value? })` | Model property | the same as an options object, and `value`: the JSON schema of one filter value | As above; with `value` the schema checks `Value` by operator before `query` runs. |
| `@Filter(columns)` | Route method parameter | `IColumnFilter[]` | Validates against those columns instead of a model's. |

`IColumnFilter<T>`:

| Field | Type | Meaning |
| --- | --- | --- |
| `column` | `string?` | Column name the client sends as `Column`. |
| `operators` | `FilterableOperators[]` | Operators the schema allows. |
| `query` | `((operator, value) => WhereFunction<T>) \| null` | Custom SQL; absent or `null` uses the built-in operator. |
| `value` | `object?` | JSON schema of one filter value. List and pair operators take an array of it, the `like` family a string. A value typed by it is never `null` over `@Filter()`, also when the schema allows `null`. Without it a custom column takes any value shape, and a plain one in an inline list any string, number or boolean. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Per-column SQL | `IColumnFilter.query`, a plain function, no DI | built-in operator map in `builders.ts` | any function returning a `WhereFunction` | Pass it to `@Filterable()` or put it in an `IColumnFilter` list. |
| Column set | `IModelDescriptor.FilterableColumns` (from `@Filterable`), or an `IColumnFilter[]` you pass | the model's `filterColumns()` | inline lists | Pass the list to `@Filter(list)` and `.filter(filters, op, list)`. |
| Columns another package adds | `ListColumnSource`, all registrations, singletons | none | any class that extends it | `@Injectable(ListColumnSource)`; see [Columns added by other packages](#columns-added-by-other-packages). |

### IColumnFilter.query: search two name columns as one

The function runs per request, so it can read the value, translate the operator and build any condition the query builder supports.

```ts sample
import { Connection, LikeLiteral, Model, ModelBase, Primary, SqlOperator, WhereFunction } from '@spinajs/orm';
import { Filterable, FilterableOperators } from '@spinajs/orm-http';

@Connection('default')
@Model('people')
export class Person extends ModelBase<Person> {
  @Primary()
  public Id: number;

  public FirstName: string;

  public LastName: string;

  /** Virtual column: no FullName in the table; filtering it searches both name columns. */
  @Filterable(['eq', 'like'], (operator: FilterableOperators, value: any): WhereFunction<unknown> => {
    // `operator` is the client's vocabulary ('eq', 'like'), not SQL: translate it.
    const sqlOperator = operator === 'like' ? SqlOperator.LIKE : SqlOperator.EQ;
    // LikeLiteral: a `%` or `_` the client sends matches only itself.
    const sqlValue = operator === 'like' ? LikeLiteral.contains(String(value)) : value;

    return function () {
      this.where(function () {
        this.where('FirstName', sqlOperator, sqlValue).orWhere('LastName', sqlOperator, sqlValue);
      });
    };
  })
  public FullName: string;
}
```

### Columns added by other packages

A package can add filter columns, sort columns and a search condition to the lists of a model it does not own, with names and types known only at run time. It can also add keys to the rows. It registers a `ListColumnSource`. `readList`, `readAggregates` and `@Filter(Model)` ask every registered source about the model on each request.

```ts sample
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { LikeLiteral, ModelBase, Wrapper } from '@spinajs/orm';
import { IListColumns, ListColumnSource } from '@spinajs/orm-http';

@Injectable(ListColumnSource)
export class CityColumns extends ListColumnSource {
  public async columns(model: typeof ModelBase): Promise<IListColumns | undefined> {
    if (model.getModelDescriptor().TableName !== 'customers') {
      return undefined; // no columns for this model
    }

    return {
      filters: [
        {
          column: 'address.city',
          operators: ['eq'],
          query: (_operator, value: unknown) => {
            // Nothing has checked the value yet.
            if (typeof value !== 'string' || value === '') {
              throw new InvalidArgument('The city filter needs a name', 'address.city');
            }
            return function () {
              this.whereExist('Address', function () {
                this.where('City', value);
              });
            };
          },
        },
      ],
      search: (text) => function () {
        this.whereExist('Address', function () {
          this.where(Wrapper.Lower('City'), 'like', LikeLiteral.contains(text.toLowerCase()));
        });
      },
    };
  }
}
```

| `IListColumns` | Meaning |
| --- | --- |
| `filters` | `IColumnFilter[]`, allowed next to the model's `@Filterable()` columns. Their `value` schema has no effect. |
| `sorts` | Optional. `IListSortColumn[]`: `{ column, apply(query, order) }`. A list request may name `column` in `sorting.by`; `apply` adds the `ORDER BY` at that place. A join it adds must match at most one row, or the page repeats rows that `total` counts once. |
| `search(text)` | Optional. The condition for the trimmed `search` text of a list, ORed with the model's `@Searchable()` columns. |
| `expandRows(rows)` | Optional. Called once with the dehydrated rows of the page; it may add keys to them, for example with one query for the whole page. Add the keys to the row objects themselves: the list answers this array, and a replaced object loses the [field set of its row](12-lists-and-includes.md#scope-projection-and-cancellation). It is not called for an empty page. |

A route that calls `query.filter()` itself injects the service `ListColumns` and passes the full column set:

```ts
@Autoinject(ListColumns)
protected Columns: ListColumns;

// in the handler
await Customer.query().filter(filter?.filters, filter?.op, await this.Columns.filterColumns(Customer));
```

- `columns()` runs on each request: keep what it reads in a cache.
- Use names that are no property of the model, for example with a prefix. For an equal name a filter uses the model's column and a sort the added one.
- `filter()` checks the column and the operator of a condition and answers `400` for one that is not allowed. The request schema does not check the value of an added column. `query(operator, value)` gets it as the client sent it and must refuse a wrong one with `InvalidArgument`. The columns of the model keep their schema.
- A list with the `columns` option offers none of these columns: a filter or a sort on one is refused with `400`, their search condition is left out, and `expandRows` is not called.
- The OpenAPI document lists only the columns of the model.

## Important behaviour

- The operator passed to `query` is a `FilterableOperators` value (`eq`, `like`, `b-like`...). Passing it straight to `where()` fails for `eq`, `neq`, `b-like`, `e-like` and the others that are not SQL.
- For a custom column `.filter()` checks only that an operator that takes a value has one; `null`, `''` and an empty array reach the function as sent. The schema checks only that `Value` is a string, number, boolean, array or `null`, and does not coerce it. Declare `value` to have the schema check it by operator, or validate `value` yourself and throw `InvalidArgument` for a `400`.
- `filterColumns()` returns `value` too, and an inline list passed to `@Filter(list)` honours it.
- No escaping runs either. A `like` built as `` `%${value}%` `` lets the client's `%` and `_` act as wildcards: a value of `%` matches every row. Pass `LikeLiteral.contains(value)` (or `startsWith` / `endsWith`) as the operand instead, as the built-in operators do.
- The function's conditions form one bracketed condition, joined to the other entries at the same level by that level's `op`, like a built-in column.
- Wrap several conditions in one `this.where(function () { ... })` so an `orWhere` inside does not leak into the surrounding group.
- `filterColumns()` returns `query` with each column, so a column set built from it keeps the custom SQL.

## Best practices

- Keep inline column lists in one constant and pass it to both `@Filter(list)` and `.filter(..., list)`.
- Use an inline list when the model lives in a package that must not depend on `@spinajs/orm-http`.
- Prefer an `exists` subquery over a join in `query`: the outer row count stays the same and paging stays correct.

## Patterns and antipatterns

```ts
// Don't: pass the client's operator to where(); 'eq' is not an SQL operator
query: (operator, value) => function () { this.where('Value', operator, value); }

// Do: translate it
query: (operator, value) => function () {
  this.where('Value', operator === 'neq' ? SqlOperator.NOT : SqlOperator.EQ, value);
}
```

```ts
// Don't: the client's `%` and `_` are wildcards, so a value of `%` matches every row
query: (_operator, value) => function () { this.where('Value', SqlOperator.LIKE, `%${value}%`); }

// Do: match the value literally
query: (_operator, value) => function () { this.where('Value', SqlOperator.LIKE, LikeLiteral.contains(String(value))); }
```

## Examples

### Filter articles by tag name through a relation

```ts sample
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Connection, HasMany, Model, ModelBase, Primary, Relation, SqlOperator } from '@spinajs/orm';
import { InvalidArgument } from '@spinajs/exceptions';
import { Filter, FilterableOperators, IColumnFilter, IFilterRequest } from '@spinajs/orm-http';

@Connection('default')
@Model('article_tags')
export class ArticleTag extends ModelBase<ArticleTag> {
  @Primary()
  public Id: number;

  public article_id: number;

  public Name: string;
}

@Connection('default')
@Model('articles')
export class Article extends ModelBase<Article> {
  @Primary()
  public Id: number;

  public Title: string;

  @HasMany(ArticleTag, { foreignKey: 'article_id', primaryKey: 'Id' })
  public Tags: Relation<ArticleTag, Article>;
}

/** Declared next to the controller: the Article model stays free of orm-http. */
const ARTICLE_FILTER: IColumnFilter<Article>[] = [
  { column: 'Title', operators: ['eq', 'like'] },
  {
    column: 'Tag',
    operators: ['eq', 'neq'],
    query: (operator: FilterableOperators, value: any) => {
      if (typeof value !== 'string' || value.trim() === '') {
        throw new InvalidArgument('The Tag filter needs a tag name', 'Tag');
      }

      return function () {
        const tagged = function (this: any) {
          this.where('Name', SqlOperator.EQ, value);
        };

        if (operator === 'neq') {
          this.whereNotExists('Tags', tagged);
        } else {
          this.whereExist('Tags', tagged);
        }
      };
    },
  },
];

@BasePath('articles')
export class TaggedArticleController extends BaseController {
  /** GET /articles?filter={"filters":[{"Column":"Tag","Operator":"eq","Value":"orm"}]} */
  @Get()
  public async list(@Filter(ARTICLE_FILTER) filter: IFilterRequest) {
    const rows = await Article.select().filter(filter?.filters, filter?.op, ARTICLE_FILTER);
    return new Ok(rows.map((r) => r.dehydrate()));
  }
}
```

### OR a custom SQL column with a plain one

```ts sample
import { Connection, LikeLiteral, Model, ModelBase, Primary, SqlOperator } from '@spinajs/orm';
import { Filterable, FilterableLogicalOperators } from '@spinajs/orm-http';

@Connection('default')
@Model('people')
export class Person extends ModelBase<Person> {
  @Primary()
  public Id: number;

  @Filterable(['eq'])
  public City: string;

  public FirstName: string;

  public LastName: string;

  @Filterable(['like'], (_operator, value) => function () {
    this.where(function () {
      this.where('FirstName', SqlOperator.LIKE, LikeLiteral.contains(String(value))).orWhere('LastName', SqlOperator.LIKE, LikeLiteral.contains(String(value)));
    });
  })
  public FullName: string;
}

/** City = city OR ( FirstName LIKE name OR LastName LIKE name ) */
export async function cityOrName(city: string, name: string) {
  return await Person.select().filter(
    [
      { Column: 'City', Operator: 'eq', Value: city },
      { Column: 'FullName', Operator: 'like', Value: name },
    ],
    FilterableLogicalOperators.Or,
  );
}
```

## Related

- [Filtering](03-filtering.md): the declaration, schema and application flow these columns plug into.
- [Filtering in `@spinajs/orm`](../orm/28-filtering.md): `where`, `whereExist`, `whereNotExists`, `whereIn` with a subquery.
- [Relations](../orm/06-relations.md): the relations `whereExist()` reads.
- [`@spinajs/custom-fields-http`](../custom-fields-http/README.md): a package that adds columns this way.
