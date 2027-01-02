# Filtering

Conditions choose the rows that a select, an update or a delete works on. `SelectQueryBuilder`, `UpdateQueryBuilder` and `DeleteQueryBuilder` share the same methods, from `where()` to sub-queries, and you can chain and group them.

```ts
const open = await Order.where('CustomerId', customerId).whereIn('Status', ['unpaid', 'overdue']).whereNull('ClosedAt');
```

## Conditions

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
| `where(Wrapper.Number(column), operator, value)`, `whereIn(Wrapper.Number(column), values)`, `where(Wrapper.Number(column), 'between', [from, to])` | `CAST(column AS DECIMAL(38,10))` (SQLite); `DECIMAL(65,30)` on MySQL, `TRY_CAST` on MSSQL, a cast behind a check of the text on PostgreSQL | Compares numbers stored as text by their value: `Model.where(Wrapper.Number('Value'), '>', 10)`. The column must be a text column. Text that is no number does not fail the select: it compares as `NULL` on PostgreSQL and MSSQL, and as its numeric prefix or `0` on MySQL and SQLite, so add the condition that picks the numeric rows (eg. the metadata key). An exponent (`'1e2'`) is no number on MSSQL, nor is one of more than three digits on PostgreSQL. In its strict mode MySQL refuses an `UPDATE` or `DELETE` whose condition reads such text. |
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
| `where(Wrapper.Lower(column), 'like', LikeLiteral.contains(text.toLowerCase()))` | `LOWER(column) LIKE ? ESCAPE '~'` | Case variants match on every dialect; accents still count. The column must be a text column: PostgreSQL has no `lower()` for a number, `uuid` or `jsonb` column and the statement fails there. Lower-case the text yourself. The text is lower-cased by JavaScript and the column by the database, so rare letters (Turkish `İ`, German `ß`) can disagree; SQLite's `LOWER()` changes only `A` to `Z`. An index on the plain column does not serve it. |
| `whereStartsWith(column, prefix)` | dialect prefix test | Every character of `prefix` is literal (`%`, `_`, `~`, and `[`, `*`, `?` where the dialect reads them). Case variants match only where the dialect's test follows a column collation that ignores case (MySQL, MSSQL); PostgreSQL and SQLite never match them. A prefix that is not a string throws `InvalidArgument` when the query compiles. |
| `whereExactly(column, value)` | `(column = ? AND <dialect exact equality>)` | Byte for byte on every dialect: case, accent and trailing-space variants never match, whatever the column collation (MySQL's `_bin` collations and MSSQL's `=` ignore trailing spaces). The plain equality stays so an index on `column` is still sought; the second part is the connection's `SqlExpressions.equalsExactly()`. A value that is not a string throws `InvalidArgument` when the query compiles. |
| `whereReadableDatetime(column)` | `<dialect readable datetime test>` | The datetime column holds a value the driver reads back as a valid date. A value the database stores but the converter cannot read does not match: a PostgreSQL `infinity` or a date past JavaScript's range, a MySQL zero day or month, SQLite text the converter does not parse. NULL never matches, so `whereNot(function () { this.whereReadableDatetime(column); })` finds the NULL and the unreadable values. The SQL is the connection's `SqlExpressions.readableDatetime()`; a driver without it throws `NotSupported` when the query compiles. |
| `whereOnJoin(callback)` | conditions from `callback` | In a populated relation they go to the relation's `JOIN ... ON`; on a root query they act as `WHERE`. |
| `clearWhere()` | | Drops every where statement. |

On a builder bound to a model, `where()` and `whereNull()` / `whereNotNull()` throw `InvalidArgument` (`column X not exists in model Y`) for a column that is neither a descriptor column, a primary key column nor a property on the model prototype. `whereIn()` / `whereNotIn()` with a list of values (and `where(column, 'in' | 'not in', list)`) apply the same rule once the ORM has read the model's table (`Orm.reloadTableInfo()` found it), and only when the query reads that table: a model whose table was not read, and the junction table a many-to-many populate reads under the target model, are not checked. A wrapped column and a sub-query are not checked; `whereIn()` with an empty list compiles `1 = 0` without the column.

## Primary key helpers

Take any `IWhereBuilder` or `IOrderByBuilder` and the model descriptor (`Model.getModelDescriptor()`). Composite keys are supported.

| Function | Emits |
| --- | --- |
| `wherePk(builder, descriptor, value)` | `pk = ?`, or `( a = ? AND b = ? )` for a composite key |
| `whereAnyPk(builder, descriptor, values)` | `pk IN (...)`, or OR-ed tuples. Empty `values` emits `1 = 0`. |
| `whereNotAnyPk(builder, descriptor, values)` | `pk NOT IN (...)`, or AND-ed negated tuples. Empty `values` adds nothing. |
| `orderByPk(builder, descriptor, order)` | One `ORDER BY` term per key column. Returns `false` when the model has no primary key. |

All four except `orderByPk` throw `OrmException` for a model without a primary key. A composite value is an array in key order or an object keyed by column name.

## Conditions on session settings

Four conditions read a setting that a [`ConnectionSessionSettings`](34-session-settings.md) provider set for the transaction. They are meant for SQL the database stores and runs later for every session, such as a row level security policy. Postgres and PGlite only; other drivers throw `NotSupported` when the query compiles.

| Method | Setting holds | Emits on PostgreSQL |
| --- | --- | --- |
| `whereInSessionList(column, setting, fallback?)` | a JSON array of strings, `["a", "b"]` | `column IN (SELECT jsonb_array_elements_text(...))` |
| `whereInSessionRecords(fields, setting, where?)` | a JSON array of objects, `[{ "type": "user", "id": "7" }]` | `(col1, col2) IN (SELECT e->>'type', e->>'id' FROM jsonb_array_elements(...) AS e WHERE e->>'kind' = ?)` |
| `whereSessionSetting(setting, value)` | text | `current_setting(setting, true) = ?` |
| `whereColumnIsSessionSetting(column, setting)` | text | `column = NULLIF(current_setting(setting, true), '')` |

```ts
query.whereInSessionList('OwnerKey', 'app.subject_keys');
query.whereInSessionRecords({ type: 'OwnerType', id: Wrapper.Text('OwnerId') }, 'app.principals', { tenant: 't1' });
query.whereSessionSetting('app.bypass', 'on');
query.whereColumnIsSessionSetting('TenantId', 'app.tenant');
```

Both list conditions compare text, since the setting holds JSON strings: wrap a non-text column with `Wrapper.Text()`, or Postgres fails on a uuid or integer column. `fields` maps a field of each object to a column. `where` names field values the object must have; they are bound. Columns are qualified like `whereColumn()` columns. An unset or empty list setting is an empty list and matches no row; with `fallback`, `whereInSessionList()` reads that setting instead. `whereColumnIsSessionSetting()` compares the column with the setting's text, so it needs `Wrapper.Text()` on a uuid or integer column too; a wrapped column can no longer use an index on it. An unset or empty setting matches no row. A setting name is a dotted identifier (`app.user`) and a field name an identifier; anything else, or `whereInSessionRecords()` with no field, throws `InvalidArgument`.

## Conditions on the database role and the policy catalog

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

## Important behaviour

- `driver.clock().now()` is the database's clock, a bound `Date` is the application's. Compare one stored column with one of them consistently: on hosts whose clocks drift apart the two disagree near a boundary.
- A query that is attached to another query cannot be executed, streamed, counted or paged on its own; it rejects with `InvalidOperation` and stays as it was, and so does its `clone()`. Build a second query, clone it before it is attached, or run `query.clone().correlateWith(undefined)` for its own rows.
- Each statement carries the connector of the call that added it, and SQL gives `AND` precedence: `where(a).where(b).orWhere(c).where(d)` compiles to `a AND b OR c AND d`, which reads as `(a AND b) OR (c AND d)`. Bracket with `where(function () { ... })` to say otherwise.
- Conditions on aggregate columns compile into `HAVING`, `whereIn()` / `whereNotIn()` with a list or a sub-select, `whereBetween()`, `whereInSet()`, `whereStartsWith()` and `whereExactly()` included, the others into `WHERE`; SQL ANDs the two clauses, and each keeps its own connectors. An `orWhere()` written next to a condition of the other clause throws `InvalidArgument` at the call, and an aggregate condition inside a `where(function () { ... })` group or a join callback, which `HAVING` cannot take, throws `InvalidArgument` when the query compiles. The ORM builds groups too: `orWhere({ a: 1, Total: 10 })`, `whereNot(function () { ... })`, a join callback and a `sync()` callback. An update or a delete has no `HAVING`: a condition on an aggregate column there throws `InvalidArgument` when it compiles.
- Every `whereAny()` / `whereAll()` / `whereNone()` is a group, so a branch on an aggregate column throws `InvalidArgument` when the query compiles (`whereAll({ Total: 10 })`), or at the call when an `OR` joins it to a `WHERE` branch (`whereAny({ Total: 10 }, { Status: 'open' })`): `HAVING` takes only conditions written on the query itself.
- `whereIn(column, [])` matches nothing, never everything. `whereObject()` maps an empty array the same way.
- For a belongsTo relation without a callback, `whereExist(relation)` and `whereNotExists(relation)` test the foreign key only (`IS NOT NULL` / `IS NULL`), not the parent row: a key that points at a missing, soft-deleted or filtered-out parent counts as a parent. With a callback both read the parent through its model's query, so its soft-delete, archive and query-middleware conditions apply and such a key counts as no parent.
- `escapeLikeValue()` escapes `%`, `_` and `~` with `LIKE_ESCAPE_CHARACTER` (`~`). A plain `where(column, 'like', value)` emits no `ESCAPE` clause and binds `value` as a raw pattern; a `LikeLiteral` operand escapes it and emits `ESCAPE '~'`.
- The escape character is `~`, not `\`: MySQL reads a backslash in a string literal as an escape of its own, so `ESCAPE '\'` does not mean the same everywhere. Without an `ESCAPE` clause a backslash in the value is an escape on MySQL and PostgreSQL and a plain character on SQLite and MSSQL.

## Best practices

- Group mixed `AND` / `OR` conditions in `where(function () { ... })` instead of relying on operator precedence.

## Patterns and antipatterns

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

## Related

- [Query builder](05-query-builder.md): columns, joins, sorting and limits of a select.
- [Differences between databases](33-database-differences.md): where `=`, `like` and the sort order depend on the driver.
- [Insert, update and delete](29-insert-update-and-delete.md): what an update or a delete without a condition does.
- [Relations](06-relations.md#relation-columns-in-conditions): conditions on the columns of a related model.
- [Session settings](34-session-settings.md): the provider behind the conditions on session settings.
- [Scopes and builder extensions](16-scopes-and-builder-extensions.md): give a set of conditions a name.
