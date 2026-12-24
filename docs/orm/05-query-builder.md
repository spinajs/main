# Query builder

Fluent builders that compose `SELECT`, `INSERT`, `UPDATE` and `DELETE` statements and run them on `await`. Start from a model static (`Order.where(...)`) to get hydrated models, or from a connection (`driver.select().from('orders')`) to get raw rows. Query middlewares hook every builder for cross-cutting rules such as tenant scoping or access control.

## How it works

1. An entry point creates a builder:
   - Model statics call `createQuery(model, BuilderClass)`. It resolves the model's connection through the `OrmConnection` factory and resolves the builder from that connection's `driver.Container`, passing the driver and the model class.
   - `OrmDriver.select<T>()`, `insert()`, `update<T>()` and `del<T>()` resolve a builder with no model.
2. The builder constructor sets `QueryContext`. The builder's list holds the `QueryMiddleware`s registered for its model, table and query method (`builder.QueryTarget`, see [Registering for some queries](#registering-for-some-queries)), resolved from the root container when the list is first read and sorted by `order`. `SelectQueryBuilder`, `InsertQueryBuilder`, `UpdateQueryBuilder` and `DeleteQueryBuilder` read it in their constructor and call `afterQueryCreation(query)` on each registered one that defines it.
3. `createQuery()` then finishes the builder:
   1. Binds the methods of the model's `_queryScopes` object to a select, update or delete builder. See [Scopes and builder extensions](16-scopes-and-builder-extensions.md).
   2. Adds a `DiscriminationMapMiddleware`. See [Discrimination maps](14-discrimination-maps.md).
   3. Sets the table to the model's `TableName`.
   4. On a select of a `@SoftDelete` or `@Archived` model, adds `WHERE <DeletedAt> IS NULL` or `<ArchivedAt> IS NULL`, when that column is among the reflected columns.
   5. Calls `database()` with the connection's `Database` option, when set.
4. Each chained call (`where`, `select`, `join`, `order`, ...) validates its arguments and resolves a statement object (`WhereStatement`, `InStatement`, `JoinStatement`, ...) from the builder's container. Nothing is compiled yet. Invalid arguments throw synchronously.
5. `await` calls `then()`, which calls `execute()`. The first call starts the run and stores its promise; every later `await` of the same builder returns that promise.
6. When no transaction is in scope and any middleware's `transactional(query)` returns `true`, steps 7 to 9 run inside `driver.transaction()`.
7. `beforeQueryExecution(query)` of every query middleware is awaited, in order. Then the same hooks are awaited for every select the statement embeds as a sub-query, each with its own middleware list and with the sub-query as `query`, an outer sub-query before the ones nested in it.
8. `driver.execute(builder)` compiles the builder with `toDB()` and sends the SQL. See [Architecture](12-architecture.md). Then `afterQueryExecution(query, result)` of every query middleware is awaited, in order, with the raw driver result.
9. The result is post-processed:
   - `asRaw()` returns the raw driver result here.
   - Otherwise every middleware's `afterQuery(data)` transforms the result, in the builder's order.
   - For a select with a model, each row becomes a model instance: the first middleware, in reverse pipeline order (highest `order` first, among equal orders the last attached first), whose `modelCreation(row)` returns a non-null value wins, otherwise the model factory creates one. The instance is hydrated and snapshotted, then `afterHydration(models)` of every middleware that defines it runs in parallel.
   - `takeFirst()` / `first()` unwrap the first row, or `undefined` for an empty result.
10. A middleware that throws, a sort on an unknown column (checked in `toDB()`), or a driver error rejects the promise.

```mermaid
sequenceDiagram
  participant App
  participant Builder as SelectQueryBuilder
  participant QM as QueryMiddleware
  participant Driver as OrmDriver
  participant BM as QueryMiddleware result hooks
  App->>Builder: Order.where('Status', 'unpaid')
  Builder->>QM: afterQueryCreation(query)
  App->>Builder: await
  Builder->>QM: transactional(query)?
  Builder->>QM: beforeQueryExecution(query)
  Builder->>Driver: execute(builder)
  Driver-->>Builder: raw rows
  Builder->>QM: afterQueryExecution(query, rows)
  Builder->>BM: afterQuery(rows)
  Builder->>BM: modelCreation(row) per row
  Builder->>BM: afterHydration(models)
  Builder-->>App: Order[]
```

### Entry points

| Call | Builder | Model bound | `await` resolves with |
| --- | --- | --- | --- |
| `Model.select()` | `SelectQueryBuilder`, no column list: it compiles to `*` until a `select(column)` narrows it | yes | model instances |
| `Model.where(...)` | `SelectQueryBuilder` with the condition and no column list, as `Model.query().where(...)`: `Order.where('Status', 'unpaid').select('Id')` compiles to ``SELECT `Id` ...`` and works as a `whereIn()` sub-select | yes | model instances |
| `Model.query()` | `SelectQueryBuilder`, no column list: it compiles to all owner columns, with or without a populated belongsTo | yes | model instances |
| `Model.all(page?, perPage?)` | `select('*')`, plus `take(perPage).skip(page * perPage)` when `page >= 0` and `perPage > 0` | yes | model instances |
| `Model.update(data)` | `UpdateQueryBuilder` with `update(data)`; a model instance as `data` throws `OrmException` | yes | driver result |
| `Model.destroy(pks?)` | `DeleteQueryBuilder` filtered by `whereAnyPk()`; an `UpdateQueryBuilder` setting `DeletedAt` for a `@SoftDelete` model. Without `pks`, the same builder with `requireWhere()` and no condition | yes | driver result |
| `createQuery(Model, BuilderClass, injectModel = true)` | any `QueryBuilder` subclass; returns `{ query, description, model, container }` | when `injectModel` is `true` | depends on the builder |
| `driver.select<T>()` | `SelectQueryBuilder<T>` | no | raw rows typed `T` |
| `driver.insert()` | `InsertQueryBuilder` | no | driver result |
| `driver.update<T>()` | `UpdateQueryBuilder<T>` | no | driver result |
| `driver.del<T>()` | `DeleteQueryBuilder<T>` | no | driver result |

After `Model.where()` or `Model.select()`, any `select(column | RawQuery)`, `selectCondition()`, `min()` / `max()` / `sum()` / `avg()` or a join callback's `select()` yields only those columns, and the awaited models lack every other column. To add a column to the full row, select `*` first: `AccessToken.where(byHash(hash)).select('*').select(ownerUuid)`. On SQLite, a narrowed query with a join and an `order()` on a column both tables have (`select('Id').order('Id').leftJoin('Client')`) can fail with `ambiguous column name: Id`; `select('*')` first avoids it. `Model.all()` starts with `*`, so `Model.all().select('Id')` compiles to ``SELECT *,`Id` ``.

Update and delete builders resolve with `{ RowsAffected }`. An insert builder adds `LastInsertId`, and `Returning` where the dialect echoes the inserted rows. The declared type of all three is `IUpdateResult`, so do not read `LastInsertId` from an update or a delete: it is `undefined`.

`Model.insert()`, `get()`, `find()`, `first()` and the other model statics are covered in [Model API](03-model-api.md). `driver.truncate()`, `schema()` and `index()` are covered in [Schema builder](09-schema-builder.md).

### Filtering

`SelectQueryBuilder`, `UpdateQueryBuilder` and `DeleteQueryBuilder` mix in `WhereBuilder` (`IWhereBuilder<T>`). Every method returns the builder.

| Method | Emits | Notes |
| --- | --- | --- |
| `where(column, value)` | `column = ?` | `null` value emits `column IS NULL`. `undefined` or `NaN` throws `InvalidArgument`. |
| `where(column, operator, value)` | `column <OP> ?` | `operator` is an `Op`: `=`, `!=`, `<>`, `<`, `<=`, `>`, `>=`, `<=>`, `like`, `rlike`, `regexp`. An unknown operator throws `InvalidArgument`. With `null`: `=` emits `IS NULL`, `!=` / `<>` emit `IS NOT NULL`, any other operator throws. The form is picked by how many arguments are passed: three arguments with an `undefined` value throw `InvalidArgument` (`operator < cannot be used with undefined value for column <column>`; with a middle argument that is no operator, `where() on column <column> got three arguments with an undefined value and no operator; for column = value pass two arguments`), also through `orWhere()`, `andWhere()`, `whereNot()` and the static `Model.where()`. Two arguments are always `column = value`, also when the value is an operator string (`where('Sign', '<')`). The value is converted through the column's declared converter with its options, else by the value's class (`Date`, `DateTime`, `boolean`, `TimeSpan`); both see the model's column, so a `DateTime` bound against a numeric column without a converter binds Unix seconds. A model instance binds its primary key, a `RawQuery` is spliced in, and a wrapped column (`Wrapper.Date(...)`) binds the value unconverted. |
| `where(column, 'between', [from, to])` / `where(column, 'not between', [from, to])` | `column BETWEEN ? AND ?` / `NOT BETWEEN ? AND ?` | `SqlOperator.BETWEEN` / `NOT_BETWEEN`, any case. The value is an array of exactly two members, none of them `null`, `undefined`, `NaN` or a `RawQuery`, or one `RawQuery` that stands for the whole range (`RawQuery.create('? AND ?', [from, to])`); anything else throws `InvalidArgument`. Each bound is converted like a `whereIn()` value: through the column's declared converter, else by the value's class, also for a wrapped column, where a single `where(Wrapper..., operator, value)` binds its value unconverted. A model instance binds its primary key; one with a composite key throws `InvalidArgument`. The column is qualified, mapped from a relation name and wrapped like any `where()` column. `orWhere()` takes the same form. |
| `where(column, 'in', values \| subQuery)` / `where(column, 'not in', ...)` | `whereIn()` / `whereNotIn()` | `SqlOperator.IN` / `NOT_IN`, any case. Compiles exactly as `whereIn(column, values)` / `whereNotIn(...)`: the same SQL, bindings, empty-array handling and value conversion. A `RawQuery` value is spliced in as for any operator (`column IN sql`). Any other value throws `InvalidArgument` (`operator in takes an array, a sub-query or a RawQuery`). `orWhere()` / `andWhere()` take the same form. |
| `where({ Status: 'paid', Region: ['EU', 'US'], ClosedAt: null })` | `whereObject()` | Each key becomes `= ?`; an array becomes `whereIn()`; `null` becomes `whereNull()`; `undefined` keys are skipped, so an optional filter object narrows by the keys that have a value. An object with keys whose every value is `undefined` throws `InvalidArgument` (`where() got an object whose every key is undefined (OwnerId); it would match every row. Leave the condition out, or pass null for IS NULL`), also through `orWhere()`, `andWhere()`, `whereObject()` and the object branches of `whereAny()` / `whereAll()` / `whereNone()`; `{}` still adds no condition. A relation key takes related rows: `{ Customer: { Country: 'PL' } }` (to-one) or `{ Lines: [{ Sku: 'A' }, { Sku: 'B' }] }` (to-many, any element) is an `EXISTS`; an empty list matches no row; a key value or a model still compares the foreign key. An empty object (`{ Customer: {} }`) matches every row that has a related row. |
| `where(function () { ... })` | `( ... )` | Nested group. `this` inside the callback is a new `WhereBuilder` on the same model and alias. TypeScript types it as `IWhereBuilder<T>` without a `this:` annotation, also under `noImplicitThis`. |
| `where(true)` / `where(false)` | `1 = 1` / `1 = 0` | Constants every dialect accepts (T-SQL has no `TRUE`/`FALSE`). |
| `where(RawQuery.create(sql, bindings))` | `sql` verbatim | Columns are not quoted or qualified. A `sql` that is empty or whitespace only throws `InvalidArgument` when `where()` is called, in every query (also inside a where group, a sub-select or a `whereExist()` callback, or through `orWhere()`): it would compile to no condition. Write `where(true)` to reach every row. |
| `where(column, operator?, RawQuery.create(sql, bindings))` | `column <OP> sql` | The raw SQL stands in for the value: no `?`, no converter; its bindings follow. |
| `where('ExpiresAt', '>', driver.clock().now())` | `ExpiresAt > <dialect now>` | `ClockQueryBuilder.now()` is the database's current instant: `CURRENT_TIMESTAMP` (PostgreSQL), `UTC_TIMESTAMP(3)`, or `NOW(3)` with `TimeZone: 'SYSTEM'` or an offset (MySQL), `SYSDATETIMEOFFSET()` (MSSQL), `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')` (SQLite). On PostgreSQL that is the start of the current transaction, the same for every statement in it; the other dialects give the time of the statement. PostgreSQL rounds a value it stamps itself to the column's precision (`TIMESTAMPTZ(3)`: milliseconds), so it can lie up to half a millisecond after the clock. In raw SQL use `driver.clock().now().Query`. `now()` and `ago()` return a `ClockExpression`, a `RawQuery`: it goes wherever a `RawQuery` goes and marks the statement as holding raw SQL like any `RawQuery`. |
| `where('CreatedAt', '<', driver.clock().ago(7, 'day'))` | `CreatedAt < <dialect now> - 7 days` | `ClockQueryBuilder.ago(amount, unit)` is `now()` less `amount` units (`'second'`, `'minute'`, `'hour'`, `'day'`: the type `IntervalUnit`, listed at runtime in `INTERVAL_UNITS`), computed by the database like `now()` (on PostgreSQL that is the start of the transaction), so an event body gets a fresh cutoff on every run. Each form is wrapped in parentheses so it splices into larger expressions: `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days'))` (SQLite), `(UTC_TIMESTAMP(3) - INTERVAL 7 DAY)`, or `(NOW(3) - INTERVAL 7 DAY)` with `TimeZone: 'SYSTEM'` or an offset (MySQL), `(CURRENT_TIMESTAMP - make_interval(days => 7))` (PostgreSQL), `(DATEADD(day, -7, SYSDATETIMEOFFSET()))` (MSSQL). `amount` must be a non-negative safe integer, else `InvalidArgument`. |
| `where(new Lazy(fn))` | statements `fn` adds | `Lazy` from `@spinajs/util`. `fn` runs at compile time against a clone of the query, with columns, joins, group-by and where cleared. Several statements are bracketed with their own connectors. In a list with only `AND` connectors the deferred statements are emitted last; with an `OR` they stay where they were written. A callback that adds an aggregate column condition throws `InvalidArgument`. In an update or a delete it runs at compile time against a new where group of the statement, as `where(function)` does, and its conditions compile in their own brackets, so an OR inside the callback stays inside them. There a callback that adds no condition, or adds an aggregate column condition, throws `InvalidArgument`. |
| `where(Wrapper.Date(column), operator?, value)` | dialect date wrap, eg. `DATE(column) >= ?` | `Wrapper.Date` / `Wrapper.DateTime` build a `Wrap`. Pass a value: a `Wrap` alone throws `InvalidArgument`. |
| `where(Wrapper.Text(column), operator, value)`, `whereIn(Wrapper.Text(column), values)` | `CAST(column AS TEXT)`; `CHAR` on MySQL, `NVARCHAR(4000)` on MSSQL | Compares a column of any type with text. A wrapped `where()` binds its value unconverted; a wrapped `whereIn()` / `whereNotIn()` (and BETWEEN) converts each value by its class only, so a `Date` becomes datetime text and a boolean `1` / `0`. `whereIn()` / `whereNotIn()` with a wrapped column and a sub-query throw `InvalidArgument`. |
| `where('Customer.Country', 'PL')` | populate, or `EXISTS` | At the top of a select, `where()` / `andWhere()` / `whereNot()` with a dotted column populate the relation and filter inside it, which ANDs the condition onto the whole query (a to-one relation's condition stays outside a top-level `OR` of the query). Everywhere else (`orWhere`, `orWhereNot`, a group or branch, an update or delete, a `whereExist()` callback) it is a correlated `EXISTS` over the relation, one per path segment, and nothing is populated. See [Relations](06-relations.md#relation-columns-in-conditions). |
| `where('Customer', 7)` | `<ForeignKey> = ?` | A relation name resolves to the relation's foreign key. |
| `where(null)` / `where(undefined)` (single argument) | nothing | No-op. |
| `orWhere(...)` / `andWhere(...)` | `OR` / `AND` before this statement | Same argument forms as `where()`. The connector belongs to the statement the call adds; a call that adds nothing (`orWhere(null)`) leaves nothing behind. `orWhere({ a: 1, b: 2 })` is one group, `OR ( a = ? AND b = ? )`. |
| `whereAny(...branches)` / `orWhereAny(...)` | `( b1 OR b2 ... )` | A branch is anything `where()` takes alone but a `Lazy`: an object (several keys are one `AND` bracket), a callback group, `true` / `false`, `RawQuery`. No branch matches no row (`1 = 0`); a branch without a condition (`{}`) makes the bracket hold for every row, so the call adds nothing, `orWhereAny()` too. |
| `whereAll(...branches)` / `orWhereAll(...)` | `( b1 AND b2 ... )` | No branch, or only branches without a condition, adds nothing. |
| `whereNone(...branches)` / `orWhereNone(...)` | `NOT ( b1 OR b2 ... )` | No branch adds nothing; a branch without a condition matches no row (`1 = 0`). |
| `orWhereNot(column, value)` / `orWhereNot(function () { ... })` | `OR column != ?` / `OR NOT ( ... )` | |
| `when(condition, callback, elseCallback?)` | | Runs `callback` (or `elseCallback`) with `this` set to the builder. |
| `hasCondition()` | | `false` when the builder holds no statement, or only groups with nothing inside, at any depth: it compiles to no condition. Groups are told apart with `WhereQueryStatement.isGroup(statement)`, a `Symbol.for` brand, so a group built by a second loaded copy of `@spinajs/orm` (its CJS and ESM builds side by side) counts too. |
| `whereNull(column)` / `whereNotNull(column)` | `IS NULL` / `IS NOT NULL` | `column` is a name or a `Wrap`: `whereNull(Wrapper.Date('ClosedAt'))` tests the wrapped expression. |
| `whereNot(column, value)` | `column != ?` | |
| `whereNot(function () { ... })` | `NOT ( ... )` | `this` inside the callback is a new nested `WhereBuilder`, as for `where(function)`. A `NULL` inside the group makes the negation `NULL`, which keeps no row. An empty group compiles to `1 = 0`. The group's `WhereQueryStatement.Not` is `true`; a query middleware reads it to tell `NOT ( ... )` from `( ... )`. |
| `whereIn(column, values \| subQuery)` / `whereNotIn(...)` | `IN (?, ...)` / `IN ( SELECT ... )` | An empty array emits `1 = 0` (`whereIn`) or `1 = 1` (`whereNotIn`). A non-array, non-builder value throws `InvalidArgument`, and so does a `NaN` anywhere in the array (`value cannot be NaN`, as `where()`): a driver would bind it as `NULL`, and `NOT IN (..., NULL)` matches no row. `Model.find()` and `Model.destroy()` with a list of keys go through the same check. For the same reason `whereNotIn()` (and `where(column, 'not in', ...)`) throws `InvalidArgument` on a `null` or `undefined` in the array (`whereNotIn() cannot exclude null or undefined; filter them out, or for NULL rows group it: where(function () { this.whereNotIn(column, list).orWhere(column, null); })`; the group keeps the `OR` from widening the rest of the query); `whereIn()` keeps them, since `IN (1, NULL)` still matches `1`. On a plain column, values are converted like `where()` values: the declared converter, else by the value's class, both with the model's column. PostgreSQL, SQLite and MSSQL bind a long list as one parameter; see [`@spinajs/orm-sql` statements](../orm-sql/03-statements.md). |
| `whereBetween(column, [from, to])` / `whereNotBetween(...)` | `BETWEEN ? AND ?` | Converts each bound as `where(column, 'between', [from, to])` does: through the column's declared converter, else by the value's class (`Date`, `DateTime`, `boolean`, `TimeSpan`), also on a builder without a model; numbers, strings and bigints are bound as given. The column is qualified with the alias the query had when the call was made, and `setAlias()` re-stamps it. A dialect's `BetweenStatement` gets the container and the model as its optional fifth constructor argument. Anything but an array of exactly two values, none of them `null`, `undefined`, `NaN` or a `RawQuery`, throws `InvalidArgument`; for a raw range use `where(column, 'between', RawQuery)`. |
| `whereExist(subQuery \| relation, callback?)` / `whereNotExists(...)` | `EXISTS ( ... )` / `NOT EXISTS ( ... )` | A relation name dispatches to the `ExistsRelationHandler` of its type. See [Relations](06-relations.md). On a belongs-to relation without a callback they compile `<ForeignKey> IS NOT NULL` / `<ForeignKey> IS NULL`; with a callback `<ForeignKey> IS NOT NULL AND EXISTS ( ... )` / `NOT EXISTS ( ... )`, so `whereNotExists()` keeps the rows whose key is NULL. A ready sub-query is correlated with the builder the call is made on (its `CorrelationSource`) unless it has one; `whereIn()` / `whereNotIn()` with a sub-query do the same. A sub-query already correlated with another query throws `InvalidArgument`. `clone()` keeps the correlation, so clone the sub-query before its first attach and give each query its own copy. |
| `whereColumn(left, operator, right)` | `left <OP> right` over two columns | Each side is a column name or a `Wrap`; `right` may be `outer(column, levels = 1)` or `concat(...)`. A side is qualified by its query's alias, or by the table when the query has none. |
| `whereColumn('Key', '>=', concat('wait:', outer('Name'), '#'))` | `Key >= <dialect concat>` | `concat(...parts)` is the `right` of `whereColumn()` as joined text, through the driver's `SqlExpressions.concat` (`\|\|` on SQLite and PostgreSQL, `CONCAT()` on MySQL and MSSQL). A string or number part is always a bound parameter, in order, never a column (reference a column with `outer()` or a `Wrap`); on PostgreSQL a `concat()` of only value parts needs a cast, so use at least one column part; `outer()` and a `Wrap` are columns, qualified as `whereColumn()` qualifies them. No parts throws `InvalidArgument`. |
| `outer(column, levels = 1)` | a column of an enclosing query | The `right` of `whereColumn()` inside a sub-query given to `whereExist()`, `whereNotExists()`, `whereIn()` or `whereNotIn()`. `levels` 1 is the query the sub-query is attached to, 2 the query that one is attached to. Resolved when the query compiles, so it follows a later `setAlias()` and a `clone()`. Outside such a sub-query it throws `InvalidOperation`. |
| `whereInSet(column, values)` / `whereNotInSet(...)` | dialect membership test on a `@Set()` column | `null`, `undefined` or a value containing `SET_DELIMITER` (`,`) throws `InvalidArgument`. |
| `where(column, 'like', LikeLiteral.contains(text))`, `LikeLiteral.startsWith(text)`, `LikeLiteral.endsWith(text)` | `column LIKE ? ESCAPE '~'`, bound `%text%`, `text%` or `%text` | Every character of `text` is literal (`%`, `_`, `~`, and `[` on MSSQL). Case variants match as the dialect's `LIKE` decides: SQLite, and MySQL / MSSQL under a case-insensitive collation, match them; PostgreSQL does not. A relation (`'Customer.Name'`) or aggregate column works as for any `where()`. A `LikeLiteral` with another operator throws `InvalidArgument`; text that is not a string throws `InvalidArgument`. A plain string operand of `like` stays a raw pattern. |
| `whereStartsWith(column, prefix)` | dialect prefix test | Every character of `prefix` is literal (`%`, `_`, `~`, and `[`, `*`, `?` where the dialect reads them). Case variants match only where the dialect's test follows a column collation that ignores case (MySQL, MSSQL); PostgreSQL and SQLite never match them. A prefix that is not a string throws `InvalidArgument` when the query compiles. |
| `whereExactly(column, value)` | `(column = ? AND <dialect exact equality>)` | Byte for byte on every dialect: case, accent and trailing-space variants never match, whatever the column collation (MySQL's `_bin` collations and MSSQL's `=` ignore trailing spaces). The plain equality stays so an index on `column` is still sought; the second part is the connection's `SqlExpressions.equalsExactly()`. A value that is not a string throws `InvalidArgument` when the query compiles. |
| `whereReadableDatetime(column)` | `<dialect readable datetime test>` | The datetime column holds a value the driver reads back as a valid date. A value the database stores but the converter cannot read does not match: a PostgreSQL `infinity` or a date past JavaScript's range, a MySQL zero day or month, SQLite text the converter does not parse. NULL never matches, so `whereNot(function () { this.whereReadableDatetime(column); })` finds the NULL and the unreadable values. The SQL is the connection's `SqlExpressions.readableDatetime()`; a driver without it throws `NotSupported` when the query compiles. |
| `whereOnJoin(callback)` | conditions from `callback` | In a populated relation they go to the relation's `JOIN ... ON`; on a root query they act as `WHERE`. |
| `clearWhere()` | | Drops every where statement. |

On a builder bound to a model, `where()` and `whereNull()` / `whereNotNull()` throw `InvalidArgument` (`column X not exists in model Y`) for a column that is neither a descriptor column, a primary key column nor a property on the model prototype. `whereIn()` / `whereNotIn()` with a list of values (and `where(column, 'in' | 'not in', list)`) apply the same rule once the ORM has read the model's table (`Orm.reloadTableInfo()` found it), and only when the query reads that table: a model whose table was not read, and the junction table a many-to-many populate reads under the target model, are not checked. A wrapped column and a sub-query are not checked; `whereIn()` with an empty list compiles `1 = 0` without the column.

#### Primary key helpers

Take any `IWhereBuilder` or `IOrderByBuilder` and the model descriptor (`Model.getModelDescriptor()`). Composite keys are supported.

| Function | Emits |
| --- | --- |
| `wherePk(builder, descriptor, value)` | `pk = ?`, or `( a = ? AND b = ? )` for a composite key |
| `whereAnyPk(builder, descriptor, values)` | `pk IN (...)`, or OR-ed tuples. Empty `values` emits `1 = 0`. |
| `whereNotAnyPk(builder, descriptor, values)` | `pk NOT IN (...)`, or AND-ed negated tuples. Empty `values` adds nothing. |
| `orderByPk(builder, descriptor, order)` | One `ORDER BY` term per key column. Returns `false` when the model has no primary key. |

All four except `orderByPk` throw `OrmException` for a model without a primary key. A composite value is an array in key order or an object keyed by column name.

#### Conditions on session settings

Four conditions read a setting that a [`ConnectionSessionSettings`](34-session-settings.md) provider set for the transaction. They are meant for SQL the database stores and runs later for every session, such as a row level security policy. Postgres and PGlite only; other drivers throw `NotSupported` when the query compiles.

| Method | Setting holds | Emits on PostgreSQL |
| --- | --- | --- |
| `whereInSessionList(column, setting)` | a JSON array of strings, `["a", "b"]` | `column IN (SELECT jsonb_array_elements_text(...))` |
| `whereInSessionRecords(fields, setting, where?)` | a JSON array of objects, `[{ "type": "user", "id": "7" }]` | `(col1, col2) IN (SELECT e->>'type', e->>'id' FROM jsonb_array_elements(...) AS e WHERE e->>'kind' = ?)` |
| `whereSessionSetting(setting, value)` | text | `current_setting(setting, true) = ?` |
| `whereColumnIsSessionSetting(column, setting)` | text | `column = NULLIF(current_setting(setting, true), '')` |

```ts
query.whereInSessionList('OwnerKey', 'app.subject_keys');
query.whereInSessionRecords({ type: 'OwnerType', id: Wrapper.Text('OwnerId') }, 'app.principals', { tenant: 't1' });
query.whereSessionSetting('app.bypass', 'on');
query.whereColumnIsSessionSetting('TenantId', 'app.tenant');
```

Both list conditions compare text, since the setting holds JSON strings: wrap a non-text column with `Wrapper.Text()`, or Postgres fails on a uuid or integer column. `fields` maps a field of each object to a column. `where` names field values the object must have; they are bound. Columns are qualified like `whereColumn()` columns. An unset or empty list setting is an empty list and matches no row. `whereColumnIsSessionSetting()` compares the column with the setting's text, so it needs `Wrapper.Text()` on a uuid or integer column too; a wrapped column can no longer use an index on it. An unset or empty setting matches no row. A setting name is a dotted identifier (`app.user`) and a field name an identifier; anything else, or `whereInSessionRecords()` with no field, throws `InvalidArgument`.

#### Conditions on the database role and the policy catalog

Two more conditions read the database, not a setting the application sends, so a session cannot claim them. Like the session conditions they suit SQL the database stores, such as a row level security policy.

| Method | True when | Emits on PostgreSQL |
| --- | --- | --- |
| `whereMemberOfRole(role)` | the database user running the statement is a member of `role`, directly or through other roles | `pg_has_role(?, 'MEMBER')` |
| `wherePolicyExists(table, { permissive?, except? })` | `table` has a row level security policy that the filter keeps | `EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass ...)` |

```ts
// the all-tenants switch counts only for members of app_ops
query.where(function () {
  this.whereSessionSetting('app.tenant_all', 'on').whereMemberOfRole('app_ops');
});

// no permissive policy on invoice other than invoice_open
query.whereNot(function () {
  this.wherePolicyExists('invoice', { permissive: true, except: ['invoice_open'] });
});
```

The role test is on `current_user`, which inside a `SECURITY DEFINER` function is the function's owner. A superuser is a member of every role. A role that does not exist makes the statement fail when the condition is evaluated; Postgres does not check it at `CREATE POLICY`. `permissive: true` counts only permissive policies, `false` only restrictive ones, unset both; `except` leaves policies out by name. For "no such policy" wrap the condition in `whereNot()`. `table` is a table name, not schema-qualified, resolved through the search path when the statement runs (when the policy is created, inside a policy); a table that does not exist fails the statement. An empty role or table name, an `except` that is not a list of non-empty names, or a `permissive` that is not a boolean throws `InvalidArgument`. Postgres and PGlite only; other drivers throw `NotSupported`.

### Columns and aggregates

Available on `SelectQueryBuilder`. `InsertQueryBuilder` shares `columns()` and `clearColumns()`.

| Method | Effect |
| --- | --- |
| `select(column, alias?)` | Adds one column. On a model-bound builder, a column that is not a non-virtual descriptor column throws `InvalidArgument`. `'*'` is always accepted. |
| `select(RawQuery)` | Adds a raw expression. |
| `selectCondition(alias, function () { ... })` | Adds `CASE WHEN <group> THEN 1 ELSE 0 END AS alias`; `this` in the callback is a nested `WhereBuilder` of the query, so `outer()` in its sub-queries names the query. Rows read through the builder hold `true` / `false` (the driver's `BooleanValueConverter`), a model gets it as a property; `asRaw()` keeps the driver's `1` / `0`. An empty group is `true`. |
| `select(new Map([[column, alias]]))` | Adds several aliased columns. Only non-virtual model columns are added, so on a builder with no model it adds nothing. |
| `columns(names)` | Replaces the column list. |
| `clearColumns()` | Empties the column list. |
| `distinct()` | `SELECT DISTINCT`. Throws `InvalidOperation` when the column list is empty or starts with `*`. A belongs-to populate or a join callback added after it keeps it. On a recursive query (`withRecursive()`) MySQL and SQL Server refuse it with `NotSupported` before anything is sent, because both forbid `DISTINCT` in the recursive member; remove duplicate rows in code. |
| `min` / `max` / `sum` / `avg(column, as?)` | Adds an aggregate column. On an aliased query the column is qualified with the alias (``SUM(`u`.`age`)``). |
| `count(column = '*', as = 'count')` | Replaces the column list with `COUNT(column) AS as`. A belongs-to populate stays as its LEFT JOIN, so its callback conditions narrow the count as they narrow the rows; other populated relations (one-to-many, many-to-many) load in selects of their own and are dropped, so their callback conditions do not narrow it. Use `whereExist()` to count owners that have a matching child. |
| `selectCount(column?, as?)` | Runs `count()` + `takeFirst()` + `asRaw()` and resolves with the count as a `number` on every driver, or `0`. |
| `asRaw<T>()` | Executes and resolves with the driver rows, skipping the middlewares' result hooks and hydration. |
| `getColumns()` | The column statements. |

### Sorting, grouping and limits

| Method | Effect |
| --- | --- |
| `order(column, direction?)` | Appends `ORDER BY column direction`. `direction` defaults to `ASC`. |
| `order(sort \| sorts[])` | Appends `ISort` entries. An entry with no `column` is dropped; a column already sorted on is not repeated. |
| `order('Customer.Name', SortOrder.ASC)` | Sorts by a column of a to-one relation, which is populated as a join. A to-many relation throws `InvalidArgument`. |
| `orderBy(column)` / `orderByDescending(column)` | `order(column, ASC)` / `order(column, DESC)`. |
| `orderable(...aliases)` | Declares aliases of raw selects as sortable. |
| `getSort()` / `getSorts()` | First sort entry or `null` / every sort entry. |
| `sortOrderOf(order)` | Normalizes a direction: `undefined` / `null` → `ASC`, `''` → `NONE`, `'asc'` / `'DESC'` → enum value. Anything else throws `InvalidArgument`. |
| `groupBy(column \| RawQuery)` / `clearGroupBy()` | `GROUP BY`. |
| `take(n)` | `LIMIT n`. `n <= 0` throws `InvalidArgument`. |
| `skip(n)` | `OFFSET n`. `n < 0` throws `InvalidArgument`. |
| `takeFirst()` | `LIMIT 1`; the builder resolves with one row or `undefined`. |
| `first()` | `takeFirst()` and execute. |
| `firstOrFail()` | Like `first()`; throws `OrmNotFoundException` carrying the SQL and bindings when nothing is found. |
| `firstOrThrow(error \| (output) => Error)` | Like `first()`; throws the given error, or the factory's error built from the compiled `ICompilerOutput`. |
| `orThrow(error \| (output) => Error)` | Executes; throws when the result is `undefined` or an empty array. |
| `getLimits()` | `IQueryLimit` (`limit`, `offset`; `-1` when unset). |

`toDB()` of a select validates every sort column: a column that is neither a non-virtual model column, a select alias, a declared `orderable()` alias nor a relation sort throws `InvalidArgument`. A query that selects a `RawQuery` and declares no `orderable()` alias skips the check. A builder with no model skips it.

### Other select members

| Member | Effect |
| --- | --- |
| `from(table, alias?)` / `setTable(table, alias?)` | Sets the table. A blank table throws `InvalidArgument`. |
| `setAlias(alias?)` | Sets the table alias and re-stamps it on existing statements, including the conditions of where groups and `selectCondition()` columns at any depth. A sub-query of `whereExist()` / `whereIn()` keeps its own alias, and the conditions a belongs-to populate merged in keep the relation's alias. So do the columns it merged in under that alias, also on a `clone()` of a query that ran `toDB()`; a merged column without an alias, or on the previous one, follows. A blank alias generates `<AliasSeparator><table><AliasSeparator>`. |
| `database(name)` | Sets the schema / database qualifier. |
| `withDeleted()` / `withArchived()` | Removes the default `DeletedAt IS NULL` / `ArchivedAt IS NULL` filter. |
| `withRecursive(rcKeyName, pkName)` / `clearRecursive()` | Compiles the query as a recursive CTE that walks descendants: rows whose `rcKeyName` matches the `pkName` of a row already found. The query's where picks the anchor rows only; the soft-delete and archive filters of a `@SoftDelete` or `@Archived` model confine every level, and so does a condition a query middleware marked as a row filter (`statement.RowFilter = true`; `@spinajs/tenancy-orm`'s tenant condition), so a deleted or archived row is not returned and the walk does not go below it (`withDeleted()` / `withArchived()` walk every row). Paging is refused: `take()`, `skip()`, `first()`, `selectCount()` and `paginate()` on a recursive query reject with `NotSupported` before anything is sent; filter the anchor rows instead. Ordering is refused too (`orderBy()`, `orderByDescending()`, `order()`): sort the rows in code. Aggregates and grouping are refused too (`count()`, `min()`, `max()`, `sum()`, `avg()`, `groupBy()`, `having`): aggregate the rows in code. Aliases, `selectCondition()` and raw select columns work. A `selectCondition()` column on a query with a table alias (`from(table, alias)`, or a `@Recursive()` populate's callback) still fails at the server: its condition keeps the anchor's alias in the recursive member. A raw column must not use the name of a selected column without a table prefix: the recursive member also joins the CTE, and the server reports the name as ambiguous. On SQL Server the walk stops at 1000 levels (`OPTION (MAXRECURSION 1000)`) and `distinct()` is refused ([T-SQL form](../orm-mssql/05-query-dialect.md#recursive-queries)). `withRecursive()` inside a belongs-to populate callback or a join's query callback throws `NotSupported`: a recursive query needs a statement of its own. Joins are refused too (any join method, or a belongs-to populate on the recursive query or in a recursive populate's callback): load the joined rows with a query of their own. |
| `populate(relation, callback?)` | Loads a relation. See [Relations](06-relations.md). |
| `all()` | Executes; resolves with the full result. Useful for typing after scopes. |
| `resultExists()` | Executes; `true` for a non-empty array or a non-null value. |
| `clone()` | Independent copy with its own execution. Query middlewares do not run again. The copy keeps `CorrelationSource`, the query a sub-query is correlated with. A populate not compiled yet is copied too and compiles into the copy alone. A populate that already compiled is shared; narrow it before the original runs. The copy gets its own `Context` with the same members, and keeps the builder's query middlewares. |
| `CorrelationSource` / `correlateWith(builder)` | The outer query this sub-query is correlated with, or `undefined`; set by `whereIn()`, `whereNotIn()`, `whereExist()` and `whereNotExists()`. |
| `mergeBuilder(builder, includeStatements = true)` | Takes over `builder`'s columns, sorts and, with `includeStatements`, its conditions and joins; `builder`'s own table is dropped. Conditions and joins of a `builder` with an alias keep reading that alias (a populate's relation query). Those of a `builder` without an alias that brings a join become this query's own: they read this query's alias, also after a later `setAlias()`. `builder` itself is left as it was. Not handled and not refused, failing at the server: a `builder` with an alias this query does not declare, and two merged joins of one table under the same alias. |
| `forUpdate()` / `forShare()` | Locks the rows the query reads until the transaction ends; call it inside a transaction. PostgreSQL emits `FOR UPDATE` / `FOR SHARE`, MySQL `FOR UPDATE` / `LOCK IN SHARE MODE`, SQL Server the table hints `UPDLOCK, ROWLOCK` / `REPEATABLEREAD, ROWLOCK`. SQLite has no row locks and emits nothing. A locking read runs on the primary and skips the result cache. A recursive query refuses it. `RowLock` holds the mode (`RowLockMode`, `'update'` or `'share'`). |
| `onPrimary()` | Runs the select on the primary, not on a [read replica](24-read-replicas.md#which-select-reads-the-primary), and past the [result cache](27-query-result-cache.md). |
| `stream({ batchSize? })` | Iterates the rows in batches (`IStreamOptions`). See [Streams](20-streams.md). |
| `paginate(options)` | Returns one page and the cursors next to it (`IKeysetPageOptions`). See [Keyset pagination](21-keyset-pagination.md). |
| `mergeStatements(builder, filter?)` | Takes over the joins of `builder` and the conditions `filter` keeps, flat: an OR among them can widen this query. |
| `mergeStatementsAsGroup(builder, filter)` | The same as one AND group, so an OR among them cannot widen this query. Aggregate conditions (`HAVING`) stay beside the group. |
| `mergeRelations(builder)` | Takes over the populated relations of `builder`. |
| `isMerged(statement)` | `true` for a condition that came from another builder through one of the merge methods. |
| `clearJoins()` | Removes the joins. |
| `validateSorts()` | Checks the sort columns as described under [Sorting, grouping and limits](#sorting-grouping-and-limits). `toDB()` calls it. |
| `state()` | A read-only snapshot for query extensions: model, relations, container, owner relation, connection and `execution`. See [Query extensions](16-scopes-and-builder-extensions.md#query-extensions). |
| `Middlewares` | The middlewares attached to this builder, in attach order. It also lists the ones the ORM attaches itself: the discrimination middleware `createQuery()` attaches to every model query, and the relation middlewares once the query compiled. |
| `toDB()` | Compiles without executing. Returns `ICompilerOutput` (`expression`, `bindings`). |
| `execute()` / `then()` / `catch()` / `finally()` | Run the query once; see step 5. |
| `Statements`, `JoinStatements`, `GroupStatements`, `CteRecursive`, `Relations`, `IsDistinct`, `Table`, `TableAlias`, `Database`, `Model`, `Driver`, `Container`, `QueryContext` | Read-only state, used by middlewares and compilers. `getColumns()`, `getSorts()`, `getLimits()` and `getOrderable()` (the names declared with `orderable()`) return the rest. |
| `Owner` | The relation this query loads, or `undefined`. `populatedFrom(query)` returns the select whose `populate()` created it. |
| `QueryScopes` | The model's [scope](16-scopes-and-builder-extensions.md#query-scopes) object, or `undefined`. |
| `QueryTarget` | An `IQueryTarget` (`model`, `table`, `method`): what the query middlewares of this builder are matched against. See [Registering for some queries](#registering-for-some-queries). |
| `Context` | What packages keep on the builder. See [Builder context](#builder-context). |

### Joins

`SelectQueryBuilder` mixes in `JoinBuilder`: `innerJoin`, `leftJoin`, `leftOuterJoin`, `rightJoin`, `rightOuterJoin`, `fullOuterJoin`, `crossJoin`, and `join(method: JoinMethod, ...)`. Each accepts:

| First argument | Meaning |
| --- | --- |
| Relation name (`'Customer'`) | Joins the relation's target model. For a to-one relation the ON clause is `source.<ForeignKey> = target.<PrimaryKey>`; otherwise `source.<PrimaryKey> = target.<ForeignKey>`. Needs a model-bound builder; throws `InvalidOperation` without a model or relations, `InvalidArgument` for an unknown name. |
| Model class | Same, finding the relation whose target is that class. |
| `IJoinStatementOptions` | Explicit join, see the table below. |
| `RawQuery` | Emits `<METHOD> <raw sql>`. |

With a relation name or model class, the second argument is a where callback whose conditions are appended to the `ON` clause. The third is a callback on a select builder for the joined model, whose columns and sorts are merged into the outer query; it runs only when the second argument is given. A sort set in a join's query callback orders by the joined table's column (`ORDER BY $Client$.Name`, under a populate's join `$Order.Client$.Name`, on SQLite `$Order_Client$.Name`); a sort by one of the callback's select aliases orders by that output column.

A query with a model, a join and no selected column compiles `SELECT <alias>.*`: the rows carry the model's own columns only, so a hydrated model keeps its own key and values, and `asRaw()` returns the model table's columns. To read a joined table's columns, select each under a name the model does not have, in the join's third callback, and add `select('*')` to keep the model's own columns beside them:

```ts
const rows = await Order.query()
  .select('*')
  .innerJoin('Client', function () {}, function () {
    this.select('Name', 'ClientName');
  })
  .asRaw(); // the order's columns and ClientName
```

A row holds one value per name, so a joined column read under a column name of the model would replace the model's own value, its key too, and a later `update()` or `destroy()` of that model would write another row. A model query whose join selects such a column (`select('Id')`, `select('Name')`, `select('Name', 'Total')` when the model has `Total`, or `select('*')` of a joined model that shares a column name) is refused with `InvalidArgument` when it compiles, before any row is read: `Order query: the join $Client$ selects Name, a column Order has too; the row would give Order the joined value. Select it under another name: select('Name', 'ClientName')`. A column of the model's own table is never refused, also under another alias (a builder merged into this one). Populated relations read their columns under the relation's prefix and are not affected, unless a populate callback selects a column the model also has (`populate('Parent', function () { this.select('Name') })`): that is refused too, and the `select()` can simply be removed. A raw column (`select(RawQuery.create(..))`) is not checked: alias a joined column there under a name the model does not have. The model's own `*` (`Model.where()` / `Model.select()` with no column list, `Model.all()`, `query().select('*')`) beside a raw join (`innerJoin(RawQuery.create(..))`, which sets no alias) compiles as `<table>.*`, not a bare `*`, so it reads the model's table only. A query without a model (`driver.select().from('t')`) still compiles `SELECT *` and returns every joined column.

| `IJoinStatementOptions` key | Type | Meaning |
| --- | --- | --- |
| `joinModel` | `Constructor<ModelBase>` | Joined model; its table, alias and driver are read from its descriptor. |
| `joinTable` | `string` | Joined table when no model is given. |
| `joinTableAlias` | `string` | Alias of the joined table. Defaults to `<AliasSeparator><model name><AliasSeparator>`. |
| `joinTableForeignKey` | `string` | Column of the joined table in the `ON` clause. |
| `sourceTablePrimaryKey` | `string` | Column of the source table in the `ON` clause. |
| `joinTableDriver` | `OrmDriver` | Driver of the joined table; required with `joinTable`. |
| `sourceModel` / `sourceTableAlias` / `sourceTableDatabase` / `joinTableDatabase` | | Source side overrides. |
| `callback` | where callback or `Lazy` | Conditions appended to `ON` with `AND`. Applied only with `joinModel`. |
| `queryCallback` | select callback | Runs on the joined model's select builder. Applied only with `joinModel` and `callback`. |
| `query` | `RawQuery` | Raw join. |
| `method` / `builder` / `onStatements` / `nestedJoins` | | Set by the builder and by relations. |

```ts
// raw table join with no models: joinTableDriver is required
driver
  .select<OrderRow[]>()
  .from('orders')
  .leftJoin({ joinTable: 'customers', joinTableAlias: 'c', sourceTablePrimaryKey: 'CustomerId', joinTableForeignKey: 'Id', joinTableDriver: driver });
```

A query that has no alias of its own when a join compiles is aliased `<AliasSeparator><table><AliasSeparator>`. When a join of the same query already uses that name in any letter case, the query becomes `<AliasSeparator><table>_1<AliasSeparator>` (then `_2`, ...). This happens in a self join of a model whose table is its class name in another case: `Folder` on table `folder` joined to its `Parent` would declare `$folder$` and `$Folder$`, which SQLite (and SQL Server or MySQL with case-insensitive names) reads as one alias. A belongs-to or has-many `populate()` names its query `<AliasSeparator><Model><AliasSeparator>` and steps the same way, also past a belongs-to populate named like the model (a many-to-many or recursive populate leaves the name to the join rule above), so a self relation that is populated and also joined (`Folder.query().populate('Parent').leftJoin('Parent')`) reads from `$Folder_1$` and joins `$Folder$`. Give the query an alias with `setAlias()` to choose the name yourself.

Joined columns are not selected unless a `queryCallback` or a `select(RawQuery)` adds them. Source and joined model must use the same driver class; otherwise the compiler throws `InvalidArgument`.

### Insert, update and delete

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

#### Guarded upserts

`insert().into('invoice_line').values(rows).onDuplicate('Id').update(['sku']).whenSame('owner_id')` writes `sku` of a conflicting row only when that row's `owner_id` equals the `owner_id` the insert writes. Each update column is compiled on its own: `CASE WHEN "invoice_line"."owner_id" = EXCLUDED."owner_id" THEN EXCLUDED."sku" ELSE "invoice_line"."sku" END` on PostgreSQL and PGlite (`excluded` on SQLite), `` `sku` = IF(`owner_id` = VALUES(`owner_id`), VALUES(`sku`), `sku`) `` on MySQL, and on SQL Server the guard joins the `MERGE` source and each assignment is a `CASE` under a plain `WHEN MATCHED`. A row of another owner is therefore "updated" to its own values: it still comes back from `RETURNING` (PostgreSQL, SQLite) or `OUTPUT` (SQL Server), and an insert of a model still learns its key. Each row of a multi-row upsert is judged on its own. The rules:

- The guard column is never assigned, even when the update list names it: MySQL assigns left to right, and a later `IF` would read the new value.
- A `RawQuery` in the update list throws `NotSupported`: a raw assignment cannot be wrapped per column.
- A guard column the insert does not write throws `InvalidArgument` when the statement compiles; `whenSame('')` throws `InvalidArgument` at once.
- A driver declares that its `OnDuplicateQueryCompiler` honours the guard with `supportedFeatures().upsertGuard`. Every SQL driver of this repository sets it. A driver's own `OnDuplicateQueryCompiler` that overrides `compile()` must honour `getGuard()` and then set `supportedFeatures().upsertGuard`; callers that depend on the guard refuse a driver without the flag.
- The guard compares with `=` under the column's collation: a `NULL` on either side never matches, so such a row is never updated, and a case-insensitive collation (MySQL's default, SQL Server's default) matches `'A'` with `'a'`. A row of another owner is still written to its own values, so row-level `UPDATE` triggers fire on it (and on PostgreSQL its `UPDATE` row-security policy is checked).

### Enums

| Enum | Values |
| --- | --- |
| `SqlOperator` | `LT`, `LTE`, `GT`, `GTE`, `NOT` (`!=`), `NOT_2` (`<>`), `EQ`, `EQ_NULL` (`<=>`), `IN`, `NOT_IN`, `NULL`, `NOT_NULL`, `BETWEEN`, `NOT_BETWEEN`, `LIKE`, `RLIKE`, `REGEXP` |
| `WhereBoolean` | `AND`, `OR` |
| `JoinMethod` | `INNER`, `LEFT`, `LEFT_OUTER`, `RIGHT`, `RIGHT_OUTER`, `FULL_OUTER`, `CROSS`, `RECURSIVE` |
| `SortOrder` | `ASC`, `DESC`, `NONE` (`''`) |
| `ColumnMethods` | `MIN`, `MAX`, `SUM`, `AVG`, `COUNT` |
| `QueryMethod` | `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `WHERE`, `SCHEMA`, `TRUNCATE` |
| `QueryContext` | `Select`, `Insert`, `InsertReturning`, `Upsert`, `Update`, `Delete`, `Schema`, `Transaction` |

### Builder types

Each group of methods is a class with an interface of its own. Type a helper with the narrowest interface it needs, so it accepts every builder that has those methods.

| Interface | Class | Methods |
| --- | --- | --- |
| `IBuilder<T>` | `Builder<T>` | Execution, middlewares, `Context`, `toDB()` |
| `IQueryBuilder` | `QueryBuilder<T>` | `from()`, `setAlias()`, `database()` |
| `IWhereBuilder<T>` | `WhereBuilder<T>` | Conditions. `WhereBranch` is the type of one branch of `whereAny()`, `whereAll()` and `whereNone()`. |
| `IColumnsBuilder` | `ColumnsBuilder` | The column list |
| `ILimitBuilder<T>` | `LimitBuilder<T>` | `take()`, `skip()`, `first()` and its variants |
| `IOrderByBuilder` | `OrderByBuilder` | Sorting |
| `IGroupByBuilder` | `GroupByBuilder` | `groupBy()`, `clearGroupBy()` |
| `IJoinBuilder` | `JoinBuilder` | Joins |
| `IWithRecursiveBuilder` | `WithRecursiveBuilder` | `withRecursive()`, `clearRecursive()` |
| `ISelectQueryBuilder<T>` | `SelectQueryBuilder<T>` | All of the above. `ITypedColumnsBuilder<T>` adds the row type to the column, sort and group methods; see [Typed queries](18-typed-queries.md). |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].AliasSeparator` | `string` | `$` | | Wraps generated table aliases (`setAlias()` with no argument, joins, relations). See [Connections](01-connections.md). |

```ts
db: { Connections: [{ Name: 'main', Driver: 'orm-driver-mysql', AliasSeparator: '$' }] }
```

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `QueryMiddleware` | Hooks a builder: execution hooks `afterQueryCreation`, `transactional`, `beforeQueryExecution`, `afterQueryExecution` and result hooks `afterQuery`, `modelCreation`, `afterHydration`, all optional, ordered by `order`. `IQueryMiddleware` is its shape. | Relation, discrimination and boolean-column middlewares, attached by the ORM | Extend it and register it for every builder, register it for some queries with `when: forQueries({ ... })`, or attach an instance or a plain object to one builder with `builder.attachMiddleware(m)`. |
| `ExistsRelationHandler` | Builds `whereExist` / `whereNotExists` for a relation name, one per `RelationType`. | `OneExistsRelationHandler`, `ManyExistsRelationHandler`, `ManyToManyExistsRelationHandler` | See [Relations](06-relations.md). |
| `ModelHook` | Model lifecycle hooks: before and after insert, update and delete, and after load, per model or app-wide. | none | Extend it and register with `@Injectable(ModelHook)`, attach it to a model with `@ModelHooks()`, or decorate a model method with `@BeforeInsert()` and its siblings. See [Model hooks](26-model-hooks.md). |
| Statements and compilers | Turn builder state into SQL. | `@spinajs/orm-sql` | See [Architecture](12-architecture.md). |

### Query middleware hooks

| Member | Called | Use it to |
| --- | --- | --- |
| `order?` | | Position in the pipeline. Default `0`; lower runs first; ties and missing or non-finite values keep registration order. `authz-orm`'s access guard uses `95`, `intl-orm` uses `1000`. |
| `afterQueryCreation?(query)` | From the select, insert, update and delete constructors, for registered middlewares | Add constraints (`where`). The model and `QueryContext` are set; the table name, the caller's conditions and the insert payload are not. |
| `beforeQueryExecution?(query)` | Once per builder, before the driver call, for every builder type; also once for every select embedded in that builder as a sub-query, after the builder's own hooks | Inspect or rewrite the finished query, eg. `forceColumn()` on an insert. May be async; awaited in order. A select with `CorrelationSource !== undefined` is a sub-query. |
| `afterQueryExecution?(query, result)` | Once per builder, after the driver call | React to the raw result. Awaited in order. |
| `transactional?(query)` | Before the before-hooks, only when no transaction is in scope | Return `true` to run before-hooks, statement and after-hooks in one `driver.transaction()`. Must answer synchronously. |
| `afterQuery?(data)` | After the driver call, unless `asRaw()`; once per stream batch | Transform the raw rows. |
| `modelCreation?(row)` | Per row of a model select; reverse pipeline order | Return the model instance for the row, or `null` to fall through. |
| `afterHydration?(models)` | After hydration; all middlewares in parallel | Load or attach related data. |
| `onJoin?(join)` | For every table a select joins, each time its SQL is built, on the middlewares registered for the joined table and those attached to the select | Add a condition to that join's `ON` with `join.on(function () { ... })`. Synchronous. |

A middleware that adds a condition every row of the statement must meet marks the statement it added `RowFilter = true`, so a recursive query keeps it in its recursive member; the ORM sets it on nothing. `groupWhere()` leaves a marked statement beside the group it makes of the others, so a middleware that runs later cannot hide it. `confinesEveryLevel(statement, model)` answers which statements the recursive member keeps (a marked row filter, or the soft-delete or archive filter `createQuery` added for `model`), so a middleware that regroups the where keeps the same ones beside its group. It leaves HAVING statements out first, and keeps beside the group only a row filter joined by AND: one joined by OR stays inside the group, where it cannot widen the rows past the group's condition, as tenancy-orm's `confine()` does:

```ts
import { WhereBoolean, WhereStatement, confinesEveryLevel } from '@spinajs/orm';

const conditions = query.Statements.filter((s) => !(s instanceof WhereStatement && s.IsAggregate));
const beside = conditions.filter((s) => confinesEveryLevel(s, query.Model) && (s.RowFilter !== true || s.Boolean === WhereBoolean.AND));
```

`builder.attachMiddleware(middleware)` adds a query middleware to that builder only. It is sorted into the builder's list by `order` and, among equal orders, runs after the registered ones. `beforeQueryExecution`, `afterQueryExecution` and `transactional` are called for it like for a registered one; `afterQueryCreation` is not, because the builder exists already. The same instance is added once. `clone()` of a select keeps it, and a query used as a sub-query runs it with the rest of its list. `builder.QueryMiddlewares` reads the list. `builder.removeMiddleware(middleware)` takes an attached one off again, by instance or by class; a middleware registered for the query cannot be removed from it and throws `InvalidOperation`. `builder.checkMiddleware(middleware)` answers whether the list holds it, registered or attached. Register a middleware for every builder when callers must not be able to forget it; attach it when a builder method is what asks for it. The list cannot change while the builder runs its `beforeQueryExecution` hooks, nor while the sub-queries it embeds run theirs: `removeMiddleware()`, and `attachMiddleware()` of a middleware with an execution hook, then throw `InvalidOperation`; a middleware with result hooks only can be attached then (a relation is attached when the query compiles). A clone holds the same middleware instance, so state the instance keeps is shared by the clone and its source. A builder merged into another one by a belongs-to `populate()` (one that is not `@Recursive()`, which runs a query of its own) or by a join callback hands over its SQL only (columns, conditions, sorts): the middlewares attached to it stay with it and do not run, and its `Context` stays too. The one exception is the `afterHydration` of a middleware attached to a belongs-to populate's query (the `this` of the populate callback): it runs over the joined models when that query populates relations of its own. The junction query of a many-to-many `populate()` takes over the middlewares attached to the populate's query that have result hooks only; one with an execution hook is dropped and does not run. The loads of a to-many relation run the relation's own query, not the populating one, so they do not get the middlewares attached to the populating query.

`writeStatementOf(query)` tells a middleware or a bulk hook whether the builder writes rows of a model: it returns `{ kind, query, model }` for an insert, update or delete built on a model (`kind` is `'insert'`, `'update'` or `'delete'` and narrows `query` to that builder) and `undefined` for a select, a schema builder or a builder without a model. A soft delete is an `'update'`. `query.Context.instanceWrite` is `true` on the statement of an instance write; only the ORM sets it. See [Bulk hooks](26-model-hooks.md#bulk-hooks).

```ts sample
import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@spinajs/di';
import { extractModelDescriptor, InsertQueryBuilder, IWhereBuilder, QueryBuilder, QueryMiddleware } from '@spinajs/orm';

export const tenantContext = new AsyncLocalStorage<{ tenantId: number }>();

function hasTenantColumn(query: QueryBuilder): boolean {
  const descriptor = query.Model ? extractModelDescriptor(query.Model) : null;
  return descriptor !== null && descriptor.Columns.some((c) => c.Name === 'TenantId');
}

@Injectable(QueryMiddleware)
export class TenantMiddleware extends QueryMiddleware {
  public order = 50;

  public afterQueryCreation(query: QueryBuilder): void {
    const tenant = tenantContext.getStore();
    if (!tenant || !hasTenantColumn(query) || query instanceof InsertQueryBuilder) {
      return;
    }

    // select, update and delete builders all mix in WhereBuilder
    (query as unknown as IWhereBuilder<unknown>).where('TenantId', tenant.tenantId);
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    const tenant = tenantContext.getStore();
    if (tenant && query instanceof InsertQueryBuilder && hasTenantColumn(query)) {
      // the payload exists only now; values() ran after construction
      query.forceColumn('TenantId', tenant.tenantId);
    }
  }
}
```

### Registering for some queries

A middleware registered with `when: forQueries(filter)` is put only into the builders the filter matches, and asked
`onJoin` only for the joins it matches. Every other builder neither builds nor holds it.

```ts
@Injectable(QueryMiddleware, { when: forQueries({ models: [Invoice], methods: [QueryMethod.SELECT] }) })
export class InvoiceReadMiddleware extends QueryMiddleware {}

DI.register(AuditDeletes).as(QueryMiddleware, { when: forQueries({ methods: [QueryMethod.DELETE, QueryMethod.TRUNCATE] }) });
```

| `IQueryTargetFilter` field | Matches |
| --- | --- |
| `models` | The listed models and their subclasses, or the models a predicate `(model) => boolean` accepts. A builder without a model does not match. `Model.truncate()` builds a truncate without a model; name its table in `tables`. |
| `tables` | The builder's table, compared without case and schema (`invoice`, `Invoice` and `"dbo"."invoice"` are one table). A builder with a model and no table yet is compared by the model's table; one with neither does not match. An index builder (`CREATE INDEX`) has no table here. |
| `methods` | The `QueryMethod` of the builder: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, or `SCHEMA` for the other schema builders, `schema().raw()` included. `executeSql()` and the session settings builder have none and do not match. `Model.destroy()` of a `@SoftDelete` model builds an `UPDATE`. |

An unset field matches every builder; the fields of one filter must all match; one entry of a field is enough.
`forQueries({})` and no `when` at all both mean every builder, as before.

- The condition reads `builder.QueryTarget`: `{ model, table, method }`. A model query has its model's table from the
  start; a builder from `driver.select()` gets its table from `from()`.
- `setTable()` and `from()` resolve the registered middlewares again when the table changes: a middleware registered
  for the new table joins the list without `afterQueryCreation` (the builder exists already), one registered only for
  the old table leaves it, and attached middlewares stay. While the builder runs its `beforeQueryExecution` hooks a table
  change throws `InvalidOperation`.
- `onJoin` is asked of the middlewares registered for the joined model and table with method `SELECT`, then of those
  attached to the select, in `order`. The middlewares of the select itself are not asked unless they are registered
  for the joined table too. One build resolves the list once per joined model and table.
- A builder class of your own with a query method of its own declares it as a getter, not a field: the base
  constructor reads it before your constructor runs.

  ```ts
  export class UpsertQueryBuilder extends InsertQueryBuilder {
    protected get queryMethod(): QueryMethod {
      return QueryMethod.INSERT;
    }
  }
  ```

- A list for a query includes `@NewInstance()` middleware classes and factory registrations, which the plain
  `DI.resolve(Array.ofType(QueryMiddleware))` leaves out: a `@NewInstance()` middleware gets an instance per builder.
- The conditions run on every builder construction and for every joined table of every build; keep them cheap.

`when` holds the static shape of a query: its model, table and query method, and registries filled when the classes
were decorated (an `@AccessResource` lookup, `DI.has(...)`). The hook holds what exists only at run time: marks on the
builder, `query.Context`, an async-local scope, configuration the instance reads. A static check left in a hook, such as
`if (join.table !== 'customer') return;`, belongs in `when`.

### Conditions on joined tables

`beforeQueryExecution` sees the statement, not the tables it joins. `onJoin` is called for each of them while the SQL
is built: a to-one populate at any depth, a join you write (`leftJoin(Model)`), a join inside a populate callback and
the target of a many-to-many relation.

| `join` member | Meaning |
| --- | --- |
| `table`, `alias` | The joined table and the alias its columns are read under. |
| `model` | The model the join names (`leftJoin(Model)`, a join by relation name). `undefined` for a to-one populate and a many-to-many target: read `relation.TargetModel`. |
| `relation` | The relation the join follows, when it follows one. |
| `method` | The `JoinMethod`. |
| `query` | The select whose SQL is being built: the query you hold, or a sub-select, a junction select or a has-many child query the ORM built. |
| `executing` | `true` when the SQL is built for a statement the driver is about to run, `false` when `toDB()` was called to print it or by `stream()` on its source. |
| `on(condition)` | ANDs `condition` with the rest of the `ON`, in brackets of its own. `this` is a where builder on the joined table and its model (`model`, else `relation.TargetModel`): a column name is qualified with the join's alias. |

`IJoinDescription` is the type of the join without `query`, `executing` and `on()`. A dialect's join statement passes one to `joinConditions(join, lists)` of the select builder, which asks the middlewares and returns the conditions to write into the `ON`. Pass the `lists` argument of `build(into, lists)` on unchanged: this `JoinMiddlewareLists` map keeps the middlewares of each joined model and table for one build.

With a `QueryResultCache` registered ([Query result cache seams](27-query-result-cache.md)) the select builder compiles the statement itself, once, before the cache is asked, and the driver runs that compilation. That compile is the compile of an execution too: `executing` is `true` in it.

```ts sample
import { Injectable } from '@spinajs/di';
import { Connection, forQueries, Model, ModelBase, Primary, QueryMiddleware } from '@spinajs/orm';
import type { IQueryJoin } from '@spinajs/orm';

@Connection('default')
@Model('customer')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Region: string;
}

export const region = { current: 'eu' };

@Injectable(QueryMiddleware, { when: forQueries({ models: [Customer] }) })
export class RegionJoinMiddleware extends QueryMiddleware {
  public onJoin(join: IQueryJoin): void {
    const current = region.current;
    join.on(function () {
      this.where('Region', current);
    });
  }
}
```

`Invoice.query().populate('Customer')` then compiles to
`LEFT JOIN customer ... ON <keys> AND ( $Customer$.Region = ? )`: an invoice whose customer is in another region is
still returned, and its `Customer` relation is empty. Invoice queries never hold `RegionJoinMiddleware`; customer queries
and every join of `customer` do.

A driver that does not extend `SqlDriver` wraps the compile of every statement it runs in
`asExecutionBuild(() => builder.toDB())`, or its joins read `executing: false`.

### Statements of a relation list's `sync()` and `update()`

```ts
query.Context.relationSync; // { readonly relation: string; readonly owner: Constructor<ModelBase> } | undefined
```

`query.Context.relationSync` names the relation list that built a statement: `relation` is the relation's property name on the owner, `owner` the owner's model class. It is set on the statements a [relation list's](06-relations.md) `sync()` or `update()` builds itself: the many-to-many select of existing links, the one-to-many orphan delete or soft-delete stamp and the many-to-many orphan delete of junction rows. It is `undefined` on every other builder, the member and junction inserts of `sync()` included (members are inserted through `ModelBase.insert`, links through a plain insert on the junction model). A `clone()` of such a statement carries it, like the rest of the builder's context. It is there in the `sync()` callback (`this.Context.relationSync`) and from `beforeQueryExecution` on, not in `afterQueryCreation`, which runs inside the builder's constructor.

`query.Context.unconfined` names the code that built a statement on rows no scope can confine, for the refusal: an audit trail's table holds the events of every tenant. `@spinajs/audit-orm` sets it on the reads of a trail asked with `allScopes: true`. A package that confines statements to a scope refuses such a statement inside a narrower one: `@spinajs/tenancy-orm` throws `NotSupported` inside a tenant ([What is refused](../tenancy-orm/02-tenant-models.md#what-is-refused)). Set it on a statement of your own that reads or changes the rows of every tenant.

`query.Context.scopedBy` names the column in which each row of the statement's table records the scope it was written in, such as an audit trail's `tenant`. `@spinajs/audit-orm` sets it on the other reads and the erasures of a trail, `readDecisionRecord` of `@spinajs/authz-orm` on its read of the decision log (`tenant`). A package that confines statements to a scope filters such a statement to its own rows: `@spinajs/tenancy-orm` appends `column = <tenant id>` inside a tenant ([What is confined](../tenancy-orm/02-tenant-models.md#what-is-confined)). With `unconfined` also set, the statement is refused.

### Builder context

Every builder has a property `Context`: a plain object in which packages and applications keep what they declared on the query. Declare your member once, with its type, then read and write it in place:

```ts
declare module '@spinajs/orm' {
  interface BuilderContext {
    trace?: { readonly label: string };
  }
}

const query = Invoice.query();
query.Context.trace = { label: 'nightly export' };
query.Context.trace?.label; // 'nightly export'
```

- Every builder kind has it: select, insert, update, delete and the schema builders. The `this` of a `sync()` callback has it too.
- `clone()` gives the copy its own `Context` with the same members. The pages of a keyset `stream()` and the copies a statement makes of its sub-queries are clones of that builder; the loads of a hasMany, many-to-many or recursive relation are clones of the relation's own query (the `this` of the populate callback), so they carry its members, not those of the query that populates.
- The copy is one level deep: a member is the same object on a builder and on its clones. Replace a member (`query.Context.trace = { ...query.Context.trace, label: 'x' }`), never edit it in place, and declare its type `readonly` so the compiler says so.
- A builder that is merged into another one (`state().execution.kind` is `merged`) hands none of its `Context` members over; a query extension decides in `onMerge` what a lost member means. What happens to its middlewares is under [Query middleware hooks](#query-middleware-hooks).
- A sub-query has a `Context` of its own. The members of the statement around it do not reach it.
- Name your member after your package or application. Two packages that declare one name with different types do not compile together.
- Keep what belongs to one execution (rows read before a write, a pending check) in the middleware, not here: a member follows the query to every later clone.
- `Context` is public: any code that holds the query can read and write it.
- `builder.QueryContext` is unrelated: it is the kind of statement (`QueryContext.Select`, ...).

### Sub-queries

A query used inside another one (`whereExist()`, `whereNotExists()`, `whereIn()` and `whereNotIn()` with a query or a
relation name) is compiled into that statement. When the statement executes, `beforeQueryExecution` of the sub-query's
own query middlewares runs for it: after the statement's own before hooks, before the SQL is built, an outer sub-query
before the ones nested in it. A middleware that filters a table filters it inside a sub-query with the same code:

```ts
public beforeQueryExecution(query: QueryBuilder): void {
  if (!(query instanceof SelectQueryBuilder) || query.Table !== 'customer') {
    return;
  }

  // groupWhere() first: an orWhere the caller wrote cannot leave the group
  query.groupWhere().where('Region', region.current);
}
```

`Invoice.query().whereExist('Customer')` then asks for invoices with a customer in the current region.
`query.CorrelationSource !== undefined` tells a sub-query from a statement. Only the before hooks run for a sub-query:
not `afterQueryCreation` again, not `transactional`, not `afterQueryExecution`, no result middleware.

`groupWhere()` leaves HAVING conditions, the groups of nested relations and the ORM's own conditions (the soft-delete
and archive filters, a keyset page predicate, the correlation of a `whereExist()` sub-query) beside the group; those are
ANDed either way, and a recursive query keeps the soft-delete and archive filters in every level only while they stay
top-level.

## Important behaviour

- `driver.clock().now()` is the database's clock, a bound `Date` is the application's. Compare one stored column with one of them consistently: on hosts whose clocks drift apart the two disagree near a boundary.
- A builder executes at most once. Awaiting it again resolves with the memoized result and runs no hook. Call `clone()` on a select for a second round trip.
- A belongsTo populate joins its target and adds the target's aliased columns to the owner's column list. When the list is still empty at that point, the owner's `*` is added first, so `query()`, `select()` and `where()` all return full owners under a populate, a dotted `where('Relation.Column', ...)` included. An explicit `select('Id')`, before or after `populate()`, is kept as it is.
- `afterQueryCreation` runs inside the constructor, before `createQuery()` sets the table and before the caller's `where()` / `values()`. `beforeQueryExecution` and `afterQueryExecution` run for every builder that executes, schema builders included.
- The before hooks of a sub-query run when its statement executes, once per execution: a clone, every page of a keyset `stream()` and a hasMany relation load run them for their own copy of the sub-query. Sub-queries are found in groups, join callbacks, condition columns and to-one populate callbacks, on selects, updates and deletes. `toDB()` called to print runs no hook, so a printed query carries the sub-query as you wrote it. A second `stream()` of the same builder runs the sub-query's hooks again on the copy the first one changed, so the filters add up; stream a `clone()` for each run. Two streams of one builder at once both write into its sub-query: each reads with the filters of both, or rejects with `InvalidOperation`.
- A sub-query attached while the SQL is built (inside a `Lazy` callback) cannot run its hooks. A statement that executes with one rejects with `InvalidOperation`. Attach the sub-query before the statement runs.
- A query that is attached to another query cannot be executed, streamed, counted or paged on its own; it rejects with `InvalidOperation` and stays as it was, and so does its `clone()`. Build a second query, clone it before it is attached, or run `query.clone().correlateWith(undefined)` for its own rows.
- A sub-query nested deeper than 16 levels rejects with `InvalidOperation`.
- A raw sub-select (`RawQuery`) is SQL text; no hook sees it. `driver.execute(builder)` runs no hook, for the builder or for its sub-queries.
- `clone()` does not run `afterQueryCreation` again. It copies the statements, which already carry the middleware constraints.
- When a middleware asks for a transaction, a throwing before-hook skips the statement and rolls back; a throwing after-hook rolls the statement back. Without a transaction an after-hook error cannot undo the statement.
- Inside a caller's `driver.transaction()`, `transactional()` is not asked and no savepoint is taken; the hooks and the statement join the caller's transaction.
- Query middlewares are resolved from the root DI container, so they apply to every connection. A builder holds the ones registered for its `QueryTarget`; see [Registering for some queries](#registering-for-some-queries).
- A registered middleware with result hooks sees every builder. Its `afterQuery` gets the result of every statement that executes, a write result and a schema query included, so it must return what it does not recognise unchanged. Its `modelCreation` and `afterHydration` run on every model select that executes, a relation loaded by its own query included; a belongs-to populated through a join is not such a query. Its models are handed to no registered middleware, only to the `afterHydration` of middlewares attached to the relation query (the `this` of the populate callback), and those only when the relation query populates relations of its own.
- `onJoin` runs every time the SQL is built, so a clone and every page of `stream()` read the middleware again, and nothing is kept on the builder. It also runs when `toDB()` is called only to print a query; `join.executing` tells the two apart.
- `onJoin` is synchronous. A middleware that needs a database round trip decides in `beforeQueryExecution`, keeps the decision on the builder and writes it in `onJoin`.
- `onJoin` is not called for a raw join (`innerJoin(RawQuery)`), which is SQL text, nor for the join of a recursive query to itself. A throw from `onJoin` fails the query.
- A raw join's table gets no condition from any middleware. A middleware that must confine every join can see a raw join in `beforeQueryExecution` as a `JoinStatement` whose `Joined.table` is `undefined`.
- A condition in `ON` does not remove rows of the joined side of a `RIGHT` or `FULL OUTER` join. A middleware that must confine those reads `join.method` and throws.
- The ORM makes two `RIGHT` joins itself, both with `join.relation` set to a many-to-many relation: the target of a relation declared with `JoinMode: 'RightJoin'`, and the target of `whereExist(relation, callback)` on a many-to-many relation. In both the `WHERE` of the junction select drops the target rows the `ON` did not match, so a condition in `ON` confines them.
- On a recursive query (`withRecursive()`) a join reaches only the recursive member of the CTE, so `join.query` is that member's select, not the builder you hold.
- A select written into a schema statement (a view body, the filter of a table clone with data, an event action) is built with `join.executing` `false`, and no query middleware sees it. A view body and an event action are stored and run later; the filter of a table clone runs once, inside the `INSERT ... SELECT` that copies the rows, unconfined like the rest of that schema statement.
- Each statement carries the connector of the call that added it, and SQL gives `AND` precedence: `where(a).where(b).orWhere(c).where(d)` compiles to `a AND b OR c AND d`, which reads as `(a AND b) OR (c AND d)`. Bracket with `where(function () { ... })` to say otherwise.
- Conditions on aggregate columns compile into `HAVING`, `whereIn()` / `whereNotIn()` with a list or a sub-select, `whereBetween()`, `whereInSet()`, `whereStartsWith()` and `whereExactly()` included, the others into `WHERE`; SQL ANDs the two clauses, and each keeps its own connectors. An `orWhere()` written next to a condition of the other clause throws `InvalidArgument` at the call, and an aggregate condition inside a `where(function () { ... })` group or a join callback, which `HAVING` cannot take, throws `InvalidArgument` when the query compiles. The ORM builds groups too: `orWhere({ a: 1, Total: 10 })`, `whereNot(function () { ... })`, a join callback and a `sync()` callback. An update or a delete has no `HAVING`: a condition on an aggregate column there throws `InvalidArgument` when it compiles.
- Every `whereAny()` / `whereAll()` / `whereNone()` is a group, so a branch on an aggregate column throws `InvalidArgument` when the query compiles (`whereAll({ Total: 10 })`), or at the call when an `OR` joins it to a `WHERE` branch (`whereAny({ Total: 10 }, { Status: 'open' })`): `HAVING` takes only conditions written on the query itself.
- `whereIn(column, [])` matches nothing, never everything. `whereObject()` maps an empty array the same way.
- An update without a `where()` throws `InvalidArgument` when it compiles, for `Model.update()` and `driver.update()` alike. Add `.where(true)` to update every row on purpose.
- An update with no column to set (`update({})`, data whose every key is an `@Ignore()` property, or no `update()` and no `increment()` call) throws `InvalidArgument` (`update of <table> sets no column`) when it compiles, as an insert with no column does. Nothing is sent. A model's `update()` and `save()` never build one: they write nothing instead. On a `@Version` model the static `Model.update()` always increments the version column, so `Model.update({})` moves the version instead of throwing.
- `Model.destroy()` with no keys returns a builder under `requireWhere()`: awaiting it before a `where()` rejects with `OrmException`. `destroy(null)` and `destroy([])` throw `OrmException` synchronously. On a `@SoftDelete` model it builds an `UPDATE` that sets `DeletedAt`; for a hard delete by condition use `createQuery(Model, DeleteQueryBuilder).query`.
- `requireWhere()` counts statements, not conditions; `where(true)` counts. `driver.del()` does not call `requireWhere()`: without a `where()` it deletes every row.
- An update or a delete whose where clause holds only groups that end with no condition (`where(function () {})`, `orWhere(function () {})`, a group holding only empty groups, `where({})` or `when(false, …)`, or a callback whose conditions all depend on input that was not given) rejects with `InvalidArgument` (`delete of <table>: its where groups added no condition, ...`) before `transactional()` and `beforeQueryExecution` run, for model and model-less builders alike. An empty group beside a condition is dropped, as in a select, and the write changes the rows that condition names: `where('Status', 'open').where(function () {})` deletes the open rows.
- Inside `whereNot()` an empty group is refused: NOT of what is left would reach rows NOT of the whole would not (`delete of <table>: a where group inside whereNot() added no condition; ...`).
- The same rule applies to a select that narrows an update or a delete (`whereIn(column, select)`, `whereExist(select)`, inside a group or nested in another sub-select): one whose where holds only groups that added no condition reads every row of its table and is refused (`delete of <table>: a sub-select of its where clause has where groups that added no condition, ...`). A sub-select with no `where()` at all reads every row on purpose and runs, and a related `whereExist('Items', cb)` keeps its correlation as its condition. Under `whereNot()`, `NOT IN` or `NOT EXISTS`, an empty group anywhere in the sub-select's where is refused, as inside `whereNot()` of the write itself. Selects themselves are not checked.
- The soft-delete and archive filters are added to selects only. Updates and deletes built by `createQuery()` see deleted and archived rows.
- `insert().into(table, schema)` reaches only the dialects that qualify a table with `database()`: MySQL, MSSQL and SQLite. PostgreSQL leaves every table unqualified and refuses a `database()` or schema argument other than the connection's own `Database` with `NotSupported` (see [PostgreSQL table references](../orm-postgres/03-queries-and-inserts.md#table-references)). To alias the insert table, for example for `ON CONFLICT ... DO UPDATE SET a = x.a + 1` on PostgreSQL or SQLite, call `setAlias('x')` after `into()`.
- `values()` resets the column list on each call and appends rows. Pass all rows to one `values([...])` call.
- A multi-row insert larger than the driver's `MaxBindings` or `MaxInsertRows` runs as several statements, in order, as one unit: in a transaction of its own, or in a savepoint of the caller's transaction when one is open. A failing statement rolls all of them back and rethrows its error; the caller's transaction stays usable, on PostgreSQL too. While it runs, the transaction's other statements wait for it (see [Transactions](08-transactions.md#important-behaviour)). An insert that fits one statement takes no savepoint. The result sums `RowsAffected`, concatenates `Returning` in insert order and reports the last statement's `LastInsertId`. Query middlewares run once for the whole insert.
- `returning()` must run before `onDuplicate()`: the duplicate builder copies the returning columns when it is created, and `onDuplicate()` sets `QueryContext.Upsert` either way.
- For a belongsTo relation without a callback, `whereExist(relation)` and `whereNotExists(relation)` test the foreign key only (`IS NOT NULL` / `IS NULL`), not the parent row: a key that points at a missing, soft-deleted or filtered-out parent counts as a parent. With a callback both read the parent through its model's query, so its soft-delete, archive and query-middleware conditions apply and such a key counts as no parent.
- `getSort()` returns only the first sort. `SqliteOrderByCompiler` in `@spinajs/orm-sqlite` reads `getSort()`, so on SQLite only the first `ORDER BY` column reaches the SQL. See [`@spinajs/orm-sqlite`](../orm-sqlite/README.md).
- `escapeLikeValue()` escapes `%`, `_` and `~` with `LIKE_ESCAPE_CHARACTER` (`~`). A plain `where(column, 'like', value)` emits no `ESCAPE` clause and binds `value` as a raw pattern; a `LikeLiteral` operand escapes it and emits `ESCAPE '~'`.
- The escape character is `~`, not `\`: MySQL reads a backslash in a string literal as an escape of its own, so `ESCAPE '\'` does not mean the same everywhere. Without an `ESCAPE` clause a backslash in the value is an escape on MySQL and PostgreSQL and a plain character on SQLite and MSSQL.

## Best practices

- Group mixed `AND` / `OR` conditions in `where(function () { ... })` instead of relying on operator precedence.
- Pass user-supplied sort input through `order({ column, order })`: `sortOrderOf()` rejects bad directions and `toDB()` rejects unknown columns with `InvalidArgument`, not a driver error.
- Append a primary key fallback when paging: `order([requested, { column: 'Id', order: SortOrder.DESC }])` or `orderByPk()`.
- Use `selectCount()` for counts; it skips hydration and returns `0` for no rows.
- Constrain in `afterQueryCreation`, inspect or amend the payload in `beforeQueryExecution` with `getColumnValues()` / `forceColumn()`.
- Set `order` on every middleware that depends on another one, eg. translate after scoping.
- Use `toDB()` in unit tests to assert on SQL and bindings without a database.

## Patterns and antipatterns

```ts
// Don't: no WHERE - this archives every order in the table
await Order.update({ Status: 'archived' });

// Do
await Order.update({ Status: 'archived' }).where('Status', 'cancelled').where('UpdatedAt', '<', cutoff);
```

```ts
// Don't: reads as (CustomerId = ? AND Status = 'unpaid') OR Status = 'overdue',
// returning overdue orders of every customer
Order.where('CustomerId', customerId).where('Status', 'unpaid').orWhere('Status', 'overdue');

// Do
Order.where('CustomerId', customerId).where(function () {
  this.where('Status', 'unpaid').orWhere('Status', 'overdue');
});
```

```ts
// Do: one bracket per method, no precedence to keep in mind
Order.where('CustomerId', customerId).whereAny({ Status: 'overdue' }, function () {
  this.where('Status', 'unpaid').where('Total', '>=', 1000);
});
// WHERE CustomerId = ? AND ( Status = ? OR ( Status = ? AND Total >= ? ) )
```

The connector in front of the bracket joins it to what was written before the method. Between the branches stands the method's connector (`OR` for `whereAny` and `whereNone`, `AND` for `whereAll`); inside one branch the conditions are ANDed: the keys of one object, the `where()` calls of one callback. One more alternative is one more branch. An object says `=`, `IN` (an array value) and `IS NULL` (`null`); any other comparison is a callback branch.

```ts
// Don't: two alternatives as two keys of one object, they are one branch and ANDed
Order.query().whereAny({ Status: 'overdue', Priority: 'high' }, { Total: 0 });
// WHERE ( ( Status = ? AND Priority = ? ) OR Total = ? )

// Do: one branch per alternative
Order.query().whereAny({ Status: 'overdue' }, { Priority: 'high' }, { Total: 0 });
// WHERE ( Status = ? OR Priority = ? OR Total = ? )
```

```ts
// Don't: `_` and `%` typed by the user act as wildcards
Customer.where('Name', 'like', `${term}%`);

// Do: match the value literally
Customer.where('Name', 'like', LikeLiteral.startsWith(term));
```

```ts
// Don't: the second await returns the first result; nothing is re-read
const query = Invoice.where('Status', 'pending');
await query;
await processPayments();
const stillPending = await query;

// Do
const query = Invoice.where('Status', 'pending');
await query;
await processPayments();
const stillPending = await query.clone();
```

```ts
// Don't: values() has not been called yet, the payload is empty here
public afterQueryCreation(query: QueryBuilder) {
  if (query instanceof InsertQueryBuilder) query.forceColumn('TenantId', tenantId);
}

// Do
public beforeQueryExecution(query: QueryBuilder) {
  if (query instanceof InsertQueryBuilder) query.forceColumn('TenantId', tenantId);
}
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

### List a customer's overdue or large unpaid orders, newest first

```ts sample
import { Connection, Model, ModelBase, Primary, SortOrder } from '@spinajs/orm';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Status: string;

  public Total: number;

  public CreatedAt: string;
}

export async function ordersNeedingAttention(customerId: number, page: number): Promise<Order[]> {
  return await Order.where('CustomerId', customerId)
    .where(function () {
      this.where('Status', 'overdue').orWhere(function () {
        this.where('Status', 'unpaid').where('Total', '>=', 1000);
      });
    })
    .order([
      { column: 'CreatedAt', order: SortOrder.DESC },
      { column: 'Id', order: SortOrder.DESC },
    ])
    .take(25)
    .skip(page * 25);
}
```

### Count paid orders and report revenue per customer

```ts sample
import { Connection, Model, ModelBase, OrmDriver, Primary } from '@spinajs/orm';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public CustomerId: number;

  public Status: string;

  public Total: number;
}

export async function paidOrderCount(customerId: number): Promise<number> {
  return await Order.where('CustomerId', customerId).where('Status', 'paid').selectCount();
}

interface RevenueRow {
  CustomerId: number;
  Revenue: number;
}

export async function revenuePerCustomer(driver: OrmDriver): Promise<RevenueRow[]> {
  return await driver
    .select<RevenueRow[]>()
    .from('orders')
    .select('CustomerId')
    .sum('Total', 'Revenue')
    .where('Status', 'paid')
    .groupBy('CustomerId')
    .orderByDescending('Revenue');
}
```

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

### Fail with a domain error when an invoice is missing

```ts sample
import { Connection, ICompilerOutput, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('invoices')
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  public InvoiceNo: string;
}

export class InvoiceNotFound extends Error {}

export async function invoiceByNumber(invoiceNumber: string): Promise<Invoice> {
  return await Invoice.where('InvoiceNo', invoiceNumber).firstOrThrow(
    (output: ICompilerOutput) => new InvoiceNotFound(`no invoice ${invoiceNumber} (${output.expression ?? ''})`),
  );
}
```

## Related

- [Model API](03-model-api.md): model statics that create these builders.
- [Scopes and builder extensions](16-scopes-and-builder-extensions.md): your own builder methods, per model or for every builder.
- [Relations](06-relations.md): `populate()`, relation middlewares, exists handlers, relation sorting.
- [Converters and hydration](04-converters-and-hydration.md): how rows become models after step 9.
- [Transactions](08-transactions.md): `driver.transaction()` used by transactional middlewares.
- [Session settings](34-session-settings.md): the provider behind the conditions on session settings.
- [Schema builder](09-schema-builder.md): DDL builders, `truncate()`, `index()`.
- [Architecture](12-architecture.md): how `toDB()` turns a builder into SQL.
- [Discrimination maps](14-discrimination-maps.md): the middleware `createQuery()` adds to every model query.
- [`@spinajs/orm-sql`](../orm-sql/README.md): the SQL each statement and compiler emits.
- [`@spinajs/orm-http`](../orm-http/README.md): request filtering and paging on top of `SelectQueryBuilder`.
