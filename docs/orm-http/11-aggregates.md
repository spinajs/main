# Aggregates

An aggregate request asks for totals instead of rows: one row per group of a column's values, with sums, averages, minimums, maximums or counts over the rows a filter keeps. The model decides which columns a request may group by and which functions it may apply to which column; `SelectQueryBuilder.aggregate()` checks the request against that and turns it into one `SELECT … GROUP BY` statement.

Both allow-lists are opt-in and empty by default. Grouping by a column lists its distinct values, and a sum exposes totals a page of rows does not show, so a column takes part only when the model says so.

## How it works

1. `@Groupable()` on a model property adds it to `IModelDescriptor.GroupableColumns`; `@Aggregatable(['sum', 'avg'])` records the functions in `IModelDescriptor.AggregatableColumns`.
2. `query.aggregate(spec)` checks the request, replaces the selected columns with the group columns and the measures, adds `GROUP BY`, the order and the limit.
3. Read the rows with `asRaw()` and pass them through `readAggregateRows(rows, spec)`: each row holds the group columns and the measures by name, with sums, averages and counts as numbers.

## Decorators

| Decorator | Applies to | Arguments | Effect |
| --- | --- | --- | --- |
| `@Groupable()` | Model property | none | The column may appear in `groupBy`, and be counted. |
| `@Aggregatable(functions)` | Model property | `AggregateFunction[]`, at least one | The column may be measured with these functions, and be counted. |

## Request shape

```json
{ "groupBy": ["Status"],
  "measures": [ { "name": "total", "fn": "sum", "column": "Amount" }, { "name": "orders", "fn": "count" } ],
  "order": [ { "column": "total", "order": "DESC" } ],
  "limit": 10 }
```

| Field | Type | Meaning |
| --- | --- | --- |
| `groupBy` | `string[]`, at most 8 (`MAX_GROUP_COLUMNS`) | One result row per distinct combination of these `@Groupable` columns. None: one row over every matching row. |
| `measures` | at least 1, at most 16 (`MAX_MEASURES`) | The values each result row carries. |
| `measures[].name` | `^[A-Za-z_][A-Za-z0-9_]{0,62}$` | The key in each result row and the SQL alias; unique, and different from every group column. |
| `measures[].fn` | `sum`, `avg`, `min`, `max`, `count` | The function. |
| `measures[].column` | `string` | The measured column. Required, and `@Aggregatable` with that function, for every function but `count`. `count` without a column counts rows; with one it counts the column's non-null values and accepts any groupable or aggregatable column. |
| `order` | `{ column, order? }[]` | By group columns or measure names. |
| `limit` | integer `>= 1` | At most 1000 rows (`MAX_AGGREGATE_ROWS`); a larger value is clamped, and an absent one is 1000. |

A request outside these rules answers `400` naming the field: an unknown or not allowed column, function or measure name, a name used twice, no measures, an order column that is neither a group nor a measure.

## Helpers

| Helper | Returns |
| --- | --- |
| `Model.aggregateColumns()` | `IAggregateColumns`: `{ groupable, aggregatable }` of the model. |
| `Model.aggregateSchema()` | The JSON schema of an aggregate request over the model. |
| `aggregateSchemaFor(columns)` | The same for an `IAggregateColumns` you write by hand. |
| `query.aggregate(spec, columns?)` | The builder; `columns` replaces the model's allow-lists. |
| `readAggregateRows(rows, spec)` | Raw rows as answer rows: the group columns and the measures, numeric text of `sum`, `avg` and `count` as numbers (PostgreSQL hands a `bigint` count back as text). |

## Limits

- No relation paths: `Customer.Name` can be neither grouped nor measured.
- No date buckets (by day, month) and no `HAVING` on a measure.

## Related

- [Filtering](03-filtering.md): the filter an aggregate is computed over.
- [Model statics and builder extension](10-model-statics-and-builder-extension.md): `aggregateColumns()`, `aggregateSchema()` and `SelectQueryBuilder.prototype.aggregate`.
