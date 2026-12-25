# Insert, update and delete

Write rows without loading them into models first: insert many rows in one call, upsert on a key conflict, and update or delete the rows that match a condition. Start from a model (`Order.update(...)`, `Order.destroy()`) or from a connection (`driver.insert()`, `driver.update()`, `driver.del()`).

```ts
await Order.update({ Status: 'archived' }).where('Status', 'cancelled');
await driver.insert().into('tags').values([{ Name: 'new' }, { Name: 'sale' }]);
```

## Builder methods

| Builder | Member | Effect |
| --- | --- | --- |
| `InsertQueryBuilder` | `into(table, schema?)` | Sets the table. `schema` qualifies it as `database(schema)` does: `into('users', 'archive')` compiles to ``INSERT INTO `archive`.`users` `` on MySQL and SQLite and to `INSERT INTO [archive].[dbo].[users]` on MSSQL (`[archive].[<Schema>].[users]` when the connection sets `Options.Schema`): `archive` names a database. |
| | `values(row \| rows[])` | Sets the column list from the keys (the union of keys for an array) and appends one value row per object. A `RawQuery` value (`values({ CreatedAt: driver.clock().now() })`, `RawQuery.create('UPPER(?)', [name])`) is written as its SQL in place of the placeholder, no converter, with its bindings in place; this holds in every row and in the insert part of an upsert or an insert-or-ignore. On MSSQL an upsert reads the row's values again for its `MERGE` source and update list; a `RawQuery` value is written as its SQL there too, its bindings in place. There the expression is evaluated again in each place, so on MSSQL a `RawQuery` value of an upsert must not refer to a column and, in a conflict column, must be deterministic (a `NEWID()` there never matches and inserts another value). Through a model (`Model.insert()`, `model.insert()`) the column's converter sees the value first: a `@DateTime()` column refuses a `RawQuery`, a `@Json()` column stores it as JSON text; use the query builder for converter columns. The SQL of a `RawQuery` value is written as given: never build it from user input; pass values through its bindings. |
| | `splitByDriverLimits()` | The payload as one builder per statement within the driver's `MaxBindings` and `MaxInsertRows`; `[this]` when it fits one statement. A `RawQuery` value counts its own bindings. Throws `OrmException` when a single row needs more parameters than the limit. |
| | `orIgnore()` / `orReplace()` | Sets `Ignore` / `Replace`; the dialect emits its insert-or-ignore / replace form. PostgreSQL and PGlite ignore `orReplace()` and write a plain `INSERT`, which fails on a conflicting row; SQL Server throws `OrmException`. |
| | `onDuplicate(columns?)` | Upsert. Returns an `OnDuplicateQueryBuilder`. Without `columns`, a model-bound builder uses the model's unique columns, or its primary key when no column is unique. Sets `QueryContext.Upsert`. An empty update list (`update([])`, no `update()` call, or a model with only key columns) keeps a conflicting row as it is and inserts a new one on every dialect. With several rows, the returned rows are the inserted ones only and do not line up with the VALUES rows; no inserted keys are reported then. |
| | `returning(columns)` | Asks the dialect to echo the inserted rows. Throws `NotSupported` when `supportedFeatures().insertReturning` is `false`. Sets `QueryContext.InsertReturning`. |
| | `getColumnValues(column)` | The value of `column` on every row, in row order; `[]` when the payload lacks it. |
| | `forceColumn(column, value)` | Overwrites (or adds) `column` on every row. |
| | `Values`, `Ignore`, `Update`, `Replace`, `Returning`, `DuplicateQueryBuilder` | Read-only state. |
| `OnDuplicateQueryBuilder` | `update(columns: Array<string \| RawQuery>)` | What to update on conflict, in one array: a column name takes the inserted row's value; a `RawQuery` is written as a whole assignment (`RawQuery.create('Hits = Hits + ?', [1])`), its bindings in place. Names and raw assignments can be mixed. |
| | `whenSame(column)` | Updates a conflicting row only when its `column` holds the value the insert writes there; a row with another value keeps every column. See [Guarded upserts](#guarded-upserts). |
| | `getGuard()` | The column `whenSame()` named, or `undefined`. |
| | `then()` / `execute()` / `toDB()` | Delegate to the insert builder. |
| | `getColumn()`, `getColumnsToUpdate()`, `getReturning()`, `getParent()` | Read by compilers. |
| `UpdateQueryBuilder` | `update(values)` / `increment(column, by = 1)` / `in(table)` / `Value` / `Increments` | Values to set; `column = column + ?` after them (calls on one column add up, `by` may be negative, a non-finite `by` or an empty column throws `InvalidArgument`); table; the set values; the increments. A column both set and incremented throws `InvalidArgument` when the query compiles. A `RawQuery` value (`update({ SeenAt: driver.clock().now() })`, `update({ Counter: RawQuery.create('Counter + ?', [n]) })`) is written as `column = <its SQL>`, no converter, with its bindings in place, before the WHERE bindings. Through a model (`Model.update()`, `model.update()`, `save()`) the column's converter sees the value first, and a converter column (`@DateTime()`, `@Json()`, …) refuses a `RawQuery`; use the query builder for those columns. After a model write, the property holds no value (`undefined`): the stored value is unknown until `refresh()`. The SQL of a `RawQuery` value is written as given: never build it from user input; pass values through its bindings. Plus every filtering method. |
| `UpdateQueryBuilder`, `DeleteQueryBuilder` | `requireWhere()` | Refuses to execute until a filtering method adds a statement after this call. Statements already present, such as a query middleware's `afterQueryCreation` filter, do not count. Executing un-narrowed rejects with `OrmException` (`Refusing an unbounded DELETE on <table>; ...`) before `transactional()` and `beforeQueryExecution` run. |
| `UpdateQueryBuilder`, `DeleteQueryBuilder` | `setAlias(alias)` | Sets the table alias (`` UPDATE `t` as `x` ``, `` DELETE FROM `t` as `x` ``) and re-stamps it on the conditions already written, including those of where groups, as the select's `setAlias()` does. |
| `DeleteQueryBuilder` | filtering methods, `take(n)` | `take` limits the rows deleted where the dialect supports it. |

## Guarded upserts

`insert().into('invoice_line').values(rows).onDuplicate('Id').update(['sku']).whenSame('owner_id')` writes `sku` of a conflicting row only when that row's `owner_id` equals the `owner_id` the insert writes. Each update column is compiled on its own: `CASE WHEN "invoice_line"."owner_id" = EXCLUDED."owner_id" THEN EXCLUDED."sku" ELSE "invoice_line"."sku" END` on PostgreSQL and PGlite (`excluded` on SQLite), `` `sku` = IF(`owner_id` = VALUES(`owner_id`), VALUES(`sku`), `sku`) `` on MySQL, and on SQL Server the guard joins the `MERGE` source and each assignment is a `CASE` under a plain `WHEN MATCHED`. A row of another owner is therefore "updated" to its own values: it still comes back from `RETURNING` (PostgreSQL, SQLite) or `OUTPUT` (SQL Server), and an insert of a model still learns its key. Each row of a multi-row upsert is judged on its own. The rules:

- The guard column is never assigned, even when the update list names it: MySQL assigns left to right, and a later `IF` would read the new value.
- A `RawQuery` in the update list throws `NotSupported`: a raw assignment cannot be wrapped per column.
- A guard column the insert does not write throws `InvalidArgument` when the statement compiles; `whenSame('')` throws `InvalidArgument` at once.
- A driver declares that its `OnDuplicateQueryCompiler` honours the guard with `supportedFeatures().upsertGuard`. Every SQL driver of this repository sets it. A driver's own `OnDuplicateQueryCompiler` that overrides `compile()` must honour `getGuard()` and then set `supportedFeatures().upsertGuard`; callers that depend on the guard refuse a driver without the flag.
- The guard compares with `=` under the column's collation: a `NULL` on either side never matches, so such a row is never updated, and a case-insensitive collation (MySQL's default, SQL Server's default) matches `'A'` with `'a'`. A row of another owner is still written to its own values, so row-level `UPDATE` triggers fire on it (and on PostgreSQL its `UPDATE` row-security policy is checked).

## Important behaviour

- An update without a `where()` throws `InvalidArgument` when it compiles, for `Model.update()` and `driver.update()` alike. Add `.where(true)` to update every row on purpose.
- An update with no column to set (`update({})`, data whose every key is an `@Ignore()` property, or no `update()` and no `increment()` call) throws `InvalidArgument` (`update of <table> sets no column`) when it compiles, as an insert with no column does. Nothing is sent. A model's `update()` and `save()` never build one: they write nothing instead. On a `@Version` model the static `Model.update()` always increments the version column, so `Model.update({})` moves the version instead of throwing.
- `Model.destroy()` with no keys returns a builder under `requireWhere()`: awaiting it before a `where()` rejects with `OrmException`. `destroy(null)` and `destroy([])` throw `OrmException` synchronously. On a `@SoftDelete` model it builds an `UPDATE` that sets `DeletedAt`; for a hard delete by condition use `createQuery(Model, DeleteQueryBuilder).query`.
- A delete without a condition throws `InvalidArgument` (`delete of <table> has no where clause; ...`) when it compiles, also with a `take(n)` and as a statement of `createEvent()`. Write `.where(true)` to delete every row, or call `truncate()`. It compiles after the query middlewares ran, so a condition one of them adds counts: with a tenant filter, `driver.del().from(table)` deletes the rows of the tenant. `whereNotIn('Id', [])` compiles to `1 = 1` and is a condition: such an update or delete reaches every row.
- `requireWhere()` is stricter: only a `where()` the caller writes after it counts. It counts statements, not conditions, so `where(true)` is enough.
- An update or a delete whose where clause holds only groups that end with no condition (`where(function () {})`, `orWhere(function () {})`, a group holding only empty groups, `where({})` or `when(false, …)`, or a callback whose conditions all depend on input that was not given) rejects with `InvalidArgument` (`delete of <table>: its where groups added no condition, ...`) before `transactional()` and `beforeQueryExecution` run, for model and model-less builders alike. An empty group beside a condition is dropped, as in a select, and the write changes the rows that condition names: `where('Status', 'open').where(function () {})` deletes the open rows.
- Inside `whereNot()` an empty group is refused: NOT of what is left would reach rows NOT of the whole would not (`delete of <table>: a where group inside whereNot() added no condition; ...`).
- The same rule applies to a select that narrows an update or a delete (`whereIn(column, select)`, `whereExist(select)`, inside a group or nested in another sub-select): one whose where holds only groups that added no condition reads every row of its table and is refused (`delete of <table>: a sub-select of its where clause has where groups that added no condition, ...`). A sub-select with no `where()` at all reads every row on purpose and runs, and a related `whereExist('Items', cb)` keeps its correlation as its condition. Under `whereNot()`, `NOT IN` or `NOT EXISTS`, an empty group anywhere in the sub-select's where is refused, as inside `whereNot()` of the write itself. Selects themselves are not checked.
- The soft-delete and archive filters are added to selects only. Updates and deletes built by `createQuery()` see deleted and archived rows.
- `insert().into(table, schema)` reaches only the dialects that qualify a table with `database()`: MySQL, MSSQL and SQLite. PostgreSQL leaves every table unqualified and refuses a `database()` or schema argument other than the connection's own `Database` with `NotSupported` (see [PostgreSQL table references](../orm-postgres/03-queries-and-inserts.md#table-references)). To alias the insert table, for example for `ON CONFLICT ... DO UPDATE SET a = x.a + 1` on PostgreSQL or SQLite, call `setAlias('x')` after `into()`.
- `values()` resets the column list on each call and appends rows. Pass all rows to one `values([...])` call.
- A multi-row insert larger than the driver's `MaxBindings` or `MaxInsertRows` runs as several statements, in order, as one unit: in a transaction of its own, or in a savepoint of the caller's transaction when one is open. A failing statement rolls all of them back and rethrows its error; the caller's transaction stays usable, on PostgreSQL too. While it runs, the transaction's other statements wait for it (see [Transactions](08-transactions.md#important-behaviour)). An insert that fits one statement takes no savepoint. The result sums `RowsAffected`, concatenates `Returning` in insert order and reports the last statement's `LastInsertId`. Query middlewares run once for the whole insert.
- `returning()` must run before `onDuplicate()`: the duplicate builder copies the returning columns when it is created, and `onDuplicate()` sets `QueryContext.Upsert` either way.

## Patterns and antipatterns

```ts
// Don't: no WHERE - this throws InvalidArgument when it compiles
await Order.update({ Status: 'archived' });

// Do
await Order.update({ Status: 'archived' }).where('Status', 'cancelled').where('UpdatedAt', '<', cutoff);
```

```ts
// Don't: the tenant middleware's WHERE does not narrow it; this rejects with OrmException
await Order.destroy();

// Don't: without a status the group is empty and the delete rejects with InvalidArgument
await Order.destroy().where(function () {
  if (status) this.where('Status', status);
});

// Do: narrow it with a real condition
await Order.destroy().where('Status', 'cancelled');
```

## Examples

### Upsert a newsletter subscriber and purge expired sessions

```ts sample
import { IUpdateResult, OrmDriver } from '@spinajs/orm';

export async function subscribe(driver: OrmDriver, email: string, name: string): Promise<void> {
  await driver.insert().into('newsletter_subscribers').values({ Email: email, Name: name }).onDuplicate('Email').update(['Name']);
}

export async function purgeExpiredSessions(driver: OrmDriver, now: Date): Promise<IUpdateResult> {
  return await driver.del().from('user_sessions').where('ExpiresAt', '<', now);
}
```

## Related

- [Query builder](05-query-builder.md#entry-points): the calls that create these builders and what they resolve with.
- [Filtering](28-filtering.md): the conditions of an update or a delete.
- [Model API](03-model-api.md): insert, update and destroy of models.
- [Model hooks](26-model-hooks.md): code that runs before and after a model's writes.
- [Transactions](08-transactions.md): run several writes together.
