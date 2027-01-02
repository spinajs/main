# Query builder

Fluent builders that compose `SELECT`, `INSERT`, `UPDATE` and `DELETE` statements and run them on `await`. Start from a model static (`Order.where(...)`) to get hydrated models, or from a connection (`driver.select().from('orders')`) to get raw rows. [Query middlewares](30-query-middlewares.md) hook every builder for cross-cutting rules such as tenant scoping or access control.

## How it works

1. An entry point creates a builder:
   - Model statics call `createQuery(model, BuilderClass)`. It resolves the model's connection through the `OrmConnection` factory and resolves the builder from that connection's `driver.Container`, passing the driver and the model class.
   - `OrmDriver.select<T>()`, `insert()`, `update<T>()` and `del<T>()` resolve a builder with no model.
2. The builder constructor sets `QueryContext`. The builder's list holds the `QueryMiddleware`s registered for its model, table and query method (`builder.QueryTarget`, see [Registering for some queries](30-query-middlewares.md#registering-for-some-queries)), resolved from the root container when the list is first read and sorted by `order`. `SelectQueryBuilder`, `InsertQueryBuilder`, `UpdateQueryBuilder` and `DeleteQueryBuilder` read it in their constructor and call `afterQueryCreation(query)` on each registered one that defines it.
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
| `createQuery(Model, BuilderClass, injectModel = true)` | any `QueryBuilder` subclass; returns `{ query, description, model, container }`. With `injectModel`, a class without its own `@Model()` throws `OrmException` | when `injectModel` is `true` | depends on the builder |
| `driver.select<T>()` | `SelectQueryBuilder<T>` | no | raw rows typed `T` |
| `driver.insert()` | `InsertQueryBuilder` | no | driver result |
| `driver.update<T>()` | `UpdateQueryBuilder<T>` | no | driver result |
| `driver.del<T>()` | `DeleteQueryBuilder<T>` | no | driver result |

After `Model.where()` or `Model.select()`, any `select(column | RawQuery)`, `selectCondition()`, `min()` / `max()` / `sum()` / `avg()` or a join callback's `select()` yields only those columns, and the awaited models lack every other column. To add a column to the full row, select `*` first: `AccessToken.query().byHash(hash).select('*').select(ownerUuid)`. `Model.all()` starts with `*`, so `Model.all().select('Id')` compiles to ``SELECT *,`Id` ``.

Update and delete builders resolve with `{ RowsAffected }`. An insert builder adds `LastInsertId`, and `Returning` where the dialect echoes the inserted rows. The declared type of all three is `IUpdateResult`, so do not read `LastInsertId` from an update or a delete: it is `undefined`.

`Model.insert()`, `get()`, `find()`, `first()` and the other model statics are covered in [Model API](03-model-api.md). `driver.truncate()`, `schema()` and `index()` are covered in [Schema builder](09-schema-builder.md).

### Filtering

The `where...()` methods, groups and sub-queries have a page of their own: [Filtering](28-filtering.md).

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
| `selectCount(column?, as?)` | Runs `count()` + `takeFirst()` + `asRaw()` and resolves with the count as a `number` on every driver, or `0`. It ignores the order, `take()` and `skip()` of the query: a paged query answers with the total of all pages. With `groupBy()` it answers with the count of one group, and no order chooses which; use `count()` there, which keeps the order. `distinct()` does not change the number: duplicates are counted. It changes the builder, so ask a clone when the page itself still has to run: `query.clone().selectCount()`. |
| `asRaw<T>()` | Executes and resolves with the driver rows, skipping the middlewares' result hooks and hydration. |
| `getColumns()` | The column statements. |

### Sorting, grouping and limits

| Method | Effect |
| --- | --- |
| `order(column, direction?)` | Appends `ORDER BY column direction`. `direction` defaults to `ASC`. In a model query with a join, a column of the model is qualified with its own table, so a joined table may have a column of that name; a select alias is not. |
| `order(sort \| sorts[])` | Appends `ISort` entries. An entry with no `column` is dropped; a column already sorted on is not repeated. |
| `order({ column, order, wrapper })` | Sorts by the wrapped column: `wrapper` is the token behind a [`Wrapper`](28-filtering.md) helper, eg. `NumberWrapper`, `TextWrapper` or `DateWrapper`. `order({ column: 'Value', wrapper: NumberWrapper })` sorts numbers stored as text by their value; text that is no number counts as `NULL` or as `0`, depending on the database (see [Filtering](28-filtering.md)), so it can come before the largest number. The column is validated as usual, and may be a relation column. |
| `order('Customer.Name', SortOrder.ASC)` | Sorts by a column of a to-one relation, which is populated as a join. A to-many relation throws `InvalidArgument`. |
| `orderBy(column)` / `orderByDescending(column)` | `order(column, ASC)` / `order(column, DESC)`. |
| `orderable(...aliases)` | Declares aliases of raw selects as sortable. In a query with a join, once you call it, declare every raw alias that has the name of a model column: a sort by an undeclared one takes the column. |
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

Where `NULL` sorts, and the order of text, depend on the database: see [Differences between databases](33-database-differences.md).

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
| `QueryTarget` | An `IQueryTarget` (`model`, `table`, `method`): what the query middlewares of this builder are matched against. See [Registering for some queries](30-query-middlewares.md#registering-for-some-queries). |
| `Context` | What packages keep on the builder. See [Builder context](30-query-middlewares.md#builder-context). |

### Joins

`SelectQueryBuilder` mixes in `JoinBuilder`: `innerJoin`, `leftJoin`, `leftOuterJoin`, `rightJoin`, `rightOuterJoin`, `fullOuterJoin`, `crossJoin`, and `join(method: JoinMethod, ...)`. Each accepts:

| First argument | Meaning |
| --- | --- |
| Relation name (`'Customer'`) | Joins the relation's target model. For a to-one relation the ON clause is `source.<ForeignKey> = target.<PrimaryKey>`, for a has-many `source.<PrimaryKey> = target.<ForeignKey>`. A many-to-many relation joins the junction table first and the target to it, see below. The name is matched without regard to letter case, as in `populate()`. Needs a model-bound builder; throws `InvalidOperation` without a model or relations, `InvalidArgument` for an unknown name. |
| Model class | Same, finding the relation whose target is that class. |
| `IJoinStatementOptions` | Explicit join, see the table below. |
| `RawQuery` | Emits `<METHOD> <raw sql>`. |

With a relation name or model class, the second argument is a where callback whose conditions are appended to the `ON` clause. The third is a callback on a select builder for the joined model, whose columns and sorts are merged into the outer query; pass `undefined` as the second argument when there are no conditions. A sort set in a join's query callback orders by the joined table's column (`ORDER BY $Client$.Name`, under a populate's join `$Order.Client$.Name`, on SQLite `$Order_Client$.Name`); a sort by one of the callback's select aliases orders by that output column.

A many-to-many relation becomes two joins of the same method, the junction table under an alias made of the relation's name (`$Tags_link$`, in a populate callback with the populate's alias before it), then the target:

```sql
-- Order.query().leftJoin('Tags')
LEFT JOIN order_tag AS $Tags_link$ ON $order$.Id = $Tags_link$.order_id
LEFT JOIN tag AS $Tag$ ON $Tags_link$.tag_id = $Tag$.Id
```

There is one row per link. The conditions of the where callback go to the `ON` of the target, so a left join returns a row without a target for each link whose target does not match; to test whether an order has a matching tag, use `whereExist()`. A soft-deleted or archived link is not joined, as in `populate()`; to join those too, write the two joins with `IJoinStatementOptions`. The soft-delete and archive filters of the target are not added, for no kind of relation: add the condition in the where callback.

A query with a model, a join and no selected column compiles `SELECT <alias>.*`: the rows carry the model's own columns only, so a hydrated model keeps its own key and values, and `asRaw()` returns the model table's columns. To read a joined table's columns, select each under a name the model does not have, in the join's third callback, and add `select('*')` to keep the model's own columns beside them:

```ts
const rows = await Order.query()
  .select('*')
  .innerJoin('Client', undefined, function () {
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
| `sourceTableAlias` | `string` | Alias of the table the join starts from, for a table joined before. Defaults to the query's own alias. |
| `sourceModel` / `sourceTableDatabase` / `joinTableDatabase` | | Source side overrides. |
| `callback` | where callback or `Lazy` | Conditions appended to `ON` with `AND`. Applied only with `joinModel`. |
| `queryCallback` | select callback | Runs on the joined model's select builder. Applied only with `joinModel`. |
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

`InsertQueryBuilder`, `UpdateQueryBuilder` and `DeleteQueryBuilder`, upserts included, have a page of their own: [Insert, update and delete](29-insert-update-and-delete.md).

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
| `QueryMiddleware` | Runs your code around the statements of the builders. | Relation, discrimination and boolean-column middlewares, attached by the ORM | See [Query middlewares](30-query-middlewares.md). |
| `ExistsRelationHandler` | Builds `whereExist` / `whereNotExists` for a relation name, one per `RelationType`. | `OneExistsRelationHandler`, `ManyExistsRelationHandler`, `ManyToManyExistsRelationHandler` | See [Relations](06-relations.md). |
| `ModelHook` | Model lifecycle hooks: before and after insert, update and delete, and after load, per model or app-wide. | none | Extend it and register with `@Injectable(ModelHook)`, attach it to a model with `@ModelHooks()`, or decorate a model method with `@BeforeInsert()` and its siblings. See [Model hooks](26-model-hooks.md). |
| Statements and compilers | Turn builder state into SQL. | `@spinajs/orm-sql` | See [Architecture](12-architecture.md). |

### Query middleware hooks

The hooks, the registration for some queries, conditions on joined tables and the builder context have a page of their own: [Query middlewares](30-query-middlewares.md).

## Important behaviour

- A builder executes at most once. Awaiting it again resolves with the memoized result and runs no hook. Call `clone()` on a select for a second round trip.
- A belongsTo populate joins its target and adds the target's aliased columns to the owner's column list. When the list is still empty at that point, the owner's `*` is added first, so `query()`, `select()` and `where()` all return full owners under a populate, a dotted `where('Relation.Column', ...)` included. An explicit `select('Id')`, before or after `populate()`, is kept as it is.
- `getSort()` returns only the first sort. A compiler of your own reads `getSorts()`, or the other `ORDER BY` columns are lost.

## Best practices

- Pass user-supplied sort input through `order({ column, order })`: `sortOrderOf()` rejects bad directions and `toDB()` rejects unknown columns with `InvalidArgument`, not a driver error.
- Append a primary key fallback when paging: `order([requested, { column: 'Id', order: SortOrder.DESC }])` or `orderByPk()`.
- Use `selectCount()` for counts; it skips hydration and returns `0` for no rows. For the total of a list page, call it on a `clone()` of the page's query.
- Use `toDB()` in unit tests to assert on SQL and bindings without a database.

## Patterns and antipatterns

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

- [Filtering](28-filtering.md): the conditions of a select, an update or a delete.
- [Insert, update and delete](29-insert-update-and-delete.md): the write builders.
- [Query middlewares](30-query-middlewares.md): your code around the statements.
- [Model API](03-model-api.md): model statics that create these builders.
- [Scopes and builder extensions](16-scopes-and-builder-extensions.md): your own builder methods, per model or for every builder.
- [Relations](06-relations.md): `populate()`, relation middlewares, exists handlers, relation sorting.
- [Converters and hydration](04-converters-and-hydration.md): how rows become models after step 9.
- [Transactions](08-transactions.md): `driver.transaction()` used by transactional middlewares.
- [Schema builder](09-schema-builder.md): DDL builders, `truncate()`, `index()`.
- [Architecture](12-architecture.md): how `toDB()` turns a builder into SQL.
- [Discrimination maps](14-discrimination-maps.md): the middleware `createQuery()` adds to every model query.
- [`@spinajs/orm-sql`](../orm-sql/README.md): the SQL each statement and compiler emits.
- [`@spinajs/orm-http`](../orm-http/README.md): request filtering and paging on top of `SelectQueryBuilder`.
