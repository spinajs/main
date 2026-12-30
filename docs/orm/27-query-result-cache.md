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
- A select inside a transaction (`Transactions.InScope`, which also covers one issued while its COMMIT or ROLLBACK is in
  flight) is never passed, nor is a select that a middleware's `transactional()` wrapped in a
  transaction of its own: a cached answer could hide the transaction's own uncommitted writes or predate its snapshot.
  A select issued in a `Transactions.afterCommit()` callback runs once the transaction ended and is passed.

## Populate queries

A populated to-one relation is a join in the select's own statement. A to-many or many-to-many relation runs a select
of its own after hydration, which reaches the port with its own statement. `populatedFrom(query)` returns the select
whose `populate()` created it, or `undefined`; a populate nested in a to-one populate returns that relation's query
first, so walk it until it returns `undefined`.

## Session settings

`driver.Transactions.sessionSettings()` returns the merged [`ConnectionSessionSettings`](34-session-settings.md) a statement issued now would run
with. Under row-level security they decide which rows a statement sees, so a cache key includes them.

## Read accessors for a cache

A cache describes what a select reads from the compiled builder. These read-only members expose what it needs:

| Member | What it returns |
|---|---|
| `SelectQueryBuilder.isMerged(statement)` | whether the statement came from another builder (a populated to-one relation) through `mergeBuilder()`, `mergeStatements()` or `mergeStatementsAsGroup()`: its `MergedInto` names this builder. The builder it came from does not report it |
| `NativeOrmRelation.RelationQuery` | the query that selects the related rows, on every native relation |
| `RawQueryStatement.Query`, `Bindings` | the SQL text and the values of a raw fragment |
| `GroupByStatement.Expression` | the column or raw expression grouped by |
| `WhereQueryStatement.Not` | whether a group is negated |

`@spinajs/cache-orm` builds its `readSet()`, `cacheTags()` and `cacheKey()` builder methods on them.

## What a write changed

The member `writeHints` of a write builder's `Context` lists the rows the statement changes when the code that built it
held them, as `WriteHint { key, before?, after? }`: `key` is the row's primary key as the model holds it (a scalar, or
a tuple or object for a composite key), `before` every column of the row as it was loaded, `after` the columns the
statement writes, with the values the model writes for them (a foreign key re-pointed through its relation carries the new owner's key). A cache renders `key` into its own tag text. A column missing from `before` has an unknown old value.
A query middleware reads `query.Context.writeHints`; code that builds a write by hand may set it; nothing in the ORM reads it.

| Statement | Hints |
|---|---|
| instance `update()` | `key`, `before` (if the instance was loaded), `after` |
| instance `destroy()`, hard or soft | `key`, `before` (if loaded) |
| instance `archive()` | `key`, `before` (if loaded), `after` (the pending columns and the `@Archived()` column) |
| `save()`: the update of a model | `key`, `before`, `after` |
| `save()`: a junction update by the junction's own key | `key`, `before`, `after` |
| `save()`: orphan updates and deletes | one `{ key }` per key |
| every insert; a junction update by the pair; a junction delete; statements written by hand | none |

An insert's rows are its own values, and a generated key arrives in the driver's answer. No hint costs a query: they
come from the snapshot taken when the row was loaded.

A statement without hints, and a hint without `before` (an instance that was never loaded) or without the column a
cache partitions by, cannot name the rows' old values: a cache treats such a write as a write of the whole table.
`before` and `after` hold the row's values, personal data included: a hint is for invalidation in the process that
runs the statement; do not log it or keep it.

## The tables a transaction has written

`driver.Transactions.writtenTables()` answers, inside a transaction, the lower-cased tables its statements have written so far
(`'all'` after a write that named no table, such as an `executeSql()` fragment or an `index()` drop without
`table()`), and `undefined` outside one. A schema statement lists the tables it names: an `alterTable()` its table, and
with `rename()` the new name too. A
savepoint that rolls back leaves its tables listed: the list may name a table nothing committed wrote, never miss
one. A table is listed before its statement runs, so a statement that
failed is listed too: a chunked insert inside your transaction runs its chunks without a savepoint, and a failing later
chunk leaves the earlier ones written. A cache uses the list to know which tables the transaction changed, for
instance to drop their entries once it commits.

A statement sent to the driver directly (`executeOnDb()`) passes no builder: it is not listed, carries no hint and no
query middleware sees it. Invalidate what it changed by hand.

## Principal-scoped statements

A package whose filter on a statement depends on who is asking adds its name to the member `principalScopes` of the
builder's `Context`, once: `query.Context.principalScopes = [...(query.Context.principalScopes ?? []), 'my-package']`.
The member is `undefined` when nobody did. A cache must not serve what such a statement returned for one principal to
another. `@spinajs/authz-orm` adds `'authz'` on every query it filters (`.accessible()`, `.within()`, `.withAccess()`,
`.withFields()`), not on `.unscoped()`. The member follows `clone()`, every page of a stream and every populate select
of the relation query it was set on; a populate select does not get the marks of its parent. A statement that executes
takes over the marks of the selects it embeds as sub-queries, so a result cache reads them on the statement it is given.
Its own marks come before the inherited ones: a cache that builds a key from the list must sort it first.

A package may also describe what its filter read, so that a cache can keep the rows per principal. Its before hook
writes a `PrincipalRead` under its own name into `query.Context.principalReads`:

| `kind` | Type | Members | Meaning |
|---|---|---|---|
| `'read'` | `DescribedRead` | `key`, `tags`, `ttlMs` (above 0), `statements` | The rows are right for `key` until a tag is bumped or `ttlMs` passes. `key` names the principal and everything else the filter rests on; `statements` are the conditions the filter added at the top level. |
| `'refused'` | `UndescribedRead` | `reason` | No run of this statement can be described: caching it is a programming error. |
| `'uncached'` | `UndescribedRead` | `reason` | This run cannot be described; run it without the cache. |

A name in `principalScopes` without an entry in `principalReads` did not describe its filter. The ORM does not copy
`principalReads` to a statement that embeds the builder: a cache that keeps such rows per principal must combine the
reads of a statement and its sub-queries itself. `@spinajs/cache-orm` does not, it refuses the statement.

A query merged into another (`mergeBuilder()`, a to-one populate, a join callback) passes no marks: a package marks the
query that runs (authz-orm refuses its marks on a merged query). A filter that reaches the database through session
settings, as row level security does, does not mark either: the settings are part of the key (see "Session
settings"). A tenant filter does not mark: the tenant is a binding of the statement in row mode and a session setting
under row level security, and `@spinajs/tenancy-cache` adds it to every cache key.

## Related

- [`@spinajs/cache-orm`](../cache-orm/README.md): the cache built on these seams.
- [Session settings](34-session-settings.md): the settings that are part of a cache key.
- [Write capture](25-write-capture.md): the rows of a write, for code that is not a cache.
