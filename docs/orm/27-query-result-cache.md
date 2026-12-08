# Query result cache seams

`@spinajs/orm` caches nothing. It has the seams a query cache such as `@spinajs/cache-orm` plugs into. With no cache
registered every statement runs exactly as before.

## The port

`QueryResultCache` has one method, `lookup(query, compiled)`. It answers rows (a hit), a `ResultCacheMiss` (the ORM
runs the driver and hands it the rows with `store(rows)`), or `undefined` (the driver runs and nothing is kept). The
ORM holds the miss for that one execution, so a cache keeps no state per select. Register one
implementation with `@Injectable(QueryResultCache)` before the Orm boots. The Orm resolves it as the last step of its
boot. A class registered for it after the boot is never consulted and hides the one the Orm resolved (the container
looks for an instance of the class registered last), so every select then runs uncached: answers stay right, nothing is
cached.

| Step of one select | What runs |
|---|---|
| 1 | every `beforeQueryExecution` hook: authz, tenancy and translation middlewares rewrite the statement here |
| 2 | the statement is compiled once, and `lookup(query, compiled)` is awaited |
| 3a | a hit (`lookup` returned rows, an empty array included): the driver is not called |
| 3b | a miss: the driver runs the same compiled statement; for a `ResultCacheMiss`, its `store(rows)` is then awaited |
| 4 | every `afterQueryExecution` hook, with the rows of 3a or 3b |
| 5 | result middlewares, hydration, populate queries, `first()` |

Never passed to the port: inserts, updates, deletes, schema statements, `executeSql()` fragments, `stream()`, a locking
read (`forUpdate()`, `forShare()`), a select that called `onPrimary()` before it ran (it asks for the committed rows,
like the write capture's key reads), the populate selects of such a select or of a locking read (followed through
to-one populates to the top), a select inside a transaction, and a select of a migration step. Every select that loads the relations of such rows
on the same connection is kept off too: the select a `@Query` or `@Virtual` relation's callback builds (it has no
owner), and the populate selects of a clone made after its original ran (after `await q`, the populates of
`await q.clone().onPrimary()`). A relation whose select runs on another connection is followed only through its owner,
so the select of such a `@Query` or `@Virtual` callback is passed. The populate selects of a stream are passed.

The ORM's own reads that feed a write or a write observer ask for the committed rows the same way and are never
passed: the write capture's key select and its before and after row reads (a `WriteObserver` records the rows the
database holds), the junction read of a relation's `sync()`, and the row re-read of `UnitOfWork.save(model, { reload:
true })` (a row it did not find turns the update into an insert). `refresh()` and `fresh()` are ordinary selects and
are passed.

- The ORM catches nothing. A throw from `lookup` or from a miss's `store` fails the statement; a cache that treats its
  own failures as misses catches them itself. A miss whose select failed in the driver is never called.
- A miss's `store` gets the array the caller then gets, and must copy the rows before it resolves: the after hooks and
  hydration change them in place afterwards.
- `lookup` must answer a hit with a copy made for that call: the same hooks change the rows of a hit in place, so the
  array and the row objects the cache keeps must not be handed out.
- `lookup` may call `query.onPrimary()`: the connection is picked after the lookup, so that one execution reads the
  primary. The flag is cleared when the execution ends, so the populate selects of its rows are still passed to the
  port (they read the connection the rows came from) and a later clone is routed again. `lookup` must not change the
  statement otherwise, because the driver runs the compilation `lookup` was given.
- That one compile is the compile of an execution, like the driver's own: a `QueryMiddleware.onJoin()` reads
  `executing: true` in it and may refuse the join there.
- A select inside a transaction is never passed, nor is a select that a middleware's `transactional()` wrapped in a
  transaction of its own: a cached answer could hide the transaction's own uncommitted writes or predate its snapshot.
  A select issued in an `afterCommit()` callback runs once the transaction ended and is passed.

## Populate queries

A populated to-one relation is a join in the select's own statement. A to-many or many-to-many relation runs a select
of its own after hydration, which reaches the port with its own statement. `populatedFrom(query)` returns the select
whose `populate()` created it, or `undefined`; a populate nested in a to-one populate returns that relation's query
first, so walk it until it returns `undefined`.

## Session settings

`OrmDriver.sessionSettingsInScope()` returns the merged `ConnectionSessionSettings` a statement issued now would run
with. Under row-level security they decide which rows a statement sees, so a cache key includes them.

## Read accessors for a cache

A cache describes what a select reads from the compiled builder. These read-only members expose what it needs:

| Member | What it returns |
|---|---|
| `SelectQueryBuilder.isMerged(statement)` | whether the statement came from another builder (a populated to-one relation) through `mergeBuilder()`, `mergeStatements()` or `mergeStatementsAsGroup()` |
| `NativeOrmRelation.RelationQuery` | the query that selects the related rows, on every native relation |
| `RawQueryStatement.Query`, `Bindings` | the SQL text and the values of a raw fragment |
| `GroupByStatement.Expression` | the column or raw expression grouped by |
| `WhereQueryStatement.Not` | whether a group is negated |

`@spinajs/cache-orm` builds its `readSet()`, `cacheTags()` and `cacheKey()` builder methods on them.
