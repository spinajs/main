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
to-one populates to the top), and a select of a migration step. The populate selects of a stream are passed, and so is
the select a `@Query` or `@Virtual` relation's callback builds: it is a query of its own with no owner, so nothing
links it to the select that populates it. A clone made after its original ran shares the original's compiled
relations, so its populate selects are followed to the original, not to the clone: after `await q`,
`await q.clone().onPrimary()` reads its own rows on the primary, but its populate selects are passed to the port.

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
- A select inside a transaction is passed too; `query.Driver.CurrentTransaction` tells it apart. So is a select that a
  middleware's `transactional()` wrapped in a transaction of its own.

## Populate queries

A populated to-one relation is a join in the select's own statement. A to-many or many-to-many relation runs a select
of its own after hydration, which reaches the port with its own statement. `populatedFrom(query)` returns the select
whose `populate()` created it, or `undefined`; a populate nested in a to-one populate returns that relation's query
first, so walk it until it returns `undefined`.

## Session settings

`OrmDriver.sessionSettingsInScope()` returns the merged `ConnectionSessionSettings` a statement issued now would run
with. Under row-level security they decide which rows a statement sees, so a cache key includes them.

## What a select reads

`readSet(query, options?)` describes the compiled select (it calls `toDB()`; inside `lookup` that costs nothing):

- `tables`: one entry per table. The main table is `row` (a lookup by the model's one-column primary key: `keys`),
  `part` (a top-level `AND` term `column = value` or `column IN (values)`: `column` and `values`) or `any`. A group of
  `AND` terms counts as top level, a negated group and a top-level `OR` do not, and conditions a populated to-one
  relation brought in restrict the joined table, not the main one. Every joined table is `any`; a table read twice is
  `any`. A to-many or many-to-many populate is not part of the parent's reads: its own select reaches the port.
- `options.partitions(table)` limits the columns a `part` read may name; without it the first qualifying term wins.
- `opaque`: the select holds something whose reads cannot be described: a raw fragment (in a where, a value, a join,
  a column or a group by; the ORM's own `1 = 1` and `1 = 0` excepted), a lazy statement, a sub-select (`whereExist`,
  `whereIn` with a query), a CTE, a populated `@Query` or `@Virtual` relation, or a statement or relation class
  `readSet` does not know.
- Conditions a `QueryMiddleware.onJoin()` adds to a join's `ON` are made each time the SQL is built and kept nowhere,
  so `readSet` does not see them: a condition that reads another table (a sub-select, raw SQL) is missing from the read
  set. Such a hook and a result cache do not go together yet.
- A view, a trigger's or a foreign key's cascaded change, and any table a stored function reads are not seen: a model
  on a view reads as the view's name, which no write names.

## The text of a value in a tag

`tagValue(value)` is the text a tag uses for a column value, and `rowTagKey(descriptor, key)` the text of a primary key
(a JSON array of the part texts for a composite key). Read sets and write hints both use them, so a read and a write of
one value name one tag.

| Value | Text |
|---|---|
| a finite number, a bigint | its decimal text: `5`, `5.5`, `10` |
| a string that is a number in canonical form | the string: `'5'` names the tag of `5` |
| a string that is a number written another way (`'05'`, `' 5'`, `'5 '`, `'5.0'`, `'1e3'`) | none |
| any other string | folded: trailing whitespace removed, then lower case (`toLowerCase()`, the same in every locale); a uuid with braces, in upper case, without hyphens or with a hyphen after any group of four digits becomes `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| `null`, `undefined`, a boolean, a date, a `Buffer` or other binary value, an object, `NaN`, an infinity | none |

A value without a text never makes a `row` or `part` read, and a cache can only treat a write of it as a write of the
whole table.

The fold is there because databases compare strings more loosely than byte for byte. MySQL and SQL Server ignore case
under their default collations; SQL Server, MySQL's `PAD SPACE` collations and Postgres `CHAR(n)` columns ignore
trailing spaces; a Postgres `citext` column ignores case and a `uuid` column takes any spelling of a uuid. With the fold
a read by `'Bob@X.com'` and a write of the row stored as `'bob@x.com'` name the same tag, so the write drops the cached
read. On a column that compares exactly, `'ABC'` and `'abc'` share a tag too: a write of one drops cached reads of the
other. That costs misses, never a wrong answer, because a cached entry is found by its compiled statement and
bindings, never by a tag.

What the fold does not cover. On a column that compares this way, a cached read can answer with an old row until its TTL
after a write that spells the value differently:

- accent-insensitive collations: MySQL 8's default `utf8mb4_0900_ai_ci`, SQL Server's `_AI` collations and a Postgres
  nondeterministic ICU collation that ignores accents treat `resume` and `résumé` as equal, their tags differ;
- kana- and width-insensitive collations: SQL Server's collations without `_KS` / `_WS` (the defaults) and MySQL's
  `utf8mb4_0900_ai_ci` treat hiragana and katakana (`あ`, `ア`) and fullwidth and halfwidth forms as equal;
- characters a collation ignores or expands: a soft hyphen (U+00AD) or a zero-width joiner inside a word, a ligature
  (`ﬁ` against `fi`), the long `ſ` against `s`;
- characters `toLowerCase()` maps differently from a collation: `'ß'` stays `'ß'` while `'SS'` becomes `'ss'` (many
  collations, MySQL's `0900` family among them, treat `ß` as `ss`); `'İ'` becomes `'i'` followed by a combining dot
  (U+0307), not `'i'`; Turkish and Azeri collations pair `I` with `ı`; the final sigma `ς` stays apart from `σ`;
- text that is equal only after Unicode normalization or width folding (`é` written as `e` plus a combining accent, the
  fullwidth `Ａ`);
- a `citext` column on a database whose locale lower-cases differently from `toLowerCase()`;
- a binary key (`BINARY(16)`, `bytea`): it has no text, so its reads are never `row` reads and its writes are blind;
- a string the database converts to the column's type: MySQL compares `'abc'` with a numeric column as `0` and `'5abc'`
  as `5`; MySQL compares `'2024-01-01'` with a `DATETIME` holding `'2024-01-01 00:00:00'` as equal, and the row's value
  names another tag when a driver returns dates as text;
- a SQL Server `uniqueidentifier` compared with a string longer than 36 characters: SQL Server drops the rest, the tag
  keeps it.

Folding also merges values a database keeps apart, which costs misses only: `'a'` and `'a '` on a `NO PAD` collation
(MySQL 8's default), a Postgres `text` column or sqlite; `'a'` and `'a\t'` everywhere (`trimEnd()` removes every
trailing whitespace character, a database ignores trailing spaces only); `'ABC'` and `'abc'` on a case-sensitive
column. Leading whitespace is kept, as every database compares it.

The texts are shared by every process that reads or writes the tags. A change of `tagValue` is a change of the tag
format: during a rolling deploy the old and the new processes would miss each other's writes until the TTL.

## What a write changed

The member `writeHints` of a write builder's `Context` lists the rows the statement changes when the code that built it
held them, as `WriteHint { id, before?, after? }`: `id` is `rowTagKey` of the row's key, `before` every column of the
row as it was loaded, `after` the columns the statement writes. A column missing from `before` has an unknown old value.
A query middleware reads `query.Context.writeHints`; code that builds a write by hand may set it; nothing in the ORM reads it.

| Statement | Hints |
|---|---|
| instance `update()` | `id`, `before` (if the instance was loaded), `after` |
| instance `destroy()`, hard or soft | `id`, `before` (if loaded) |
| `save()`: the update of a model | `id`, `before`, `after` |
| `save()`: a junction update by the junction's own key | `id`, `before`, `after` |
| `save()`: orphan updates and deletes | one `{ id }` per key |
| every insert; a junction update by the pair; a junction delete; `archive()`; statements written by hand | none |

An insert's rows are its own values, and a generated key arrives in the driver's answer. No hint costs a query: they
come from the snapshot taken when the row was loaded.

A statement without hints, and a hint without `before` (an instance that was never loaded) or without the column a
cache partitions by, cannot name the rows' old values: a cache treats such a write as a write of the whole table.
`before` and `after` hold the row's values, personal data included: a hint is for invalidation in the process that
runs the statement; do not log it or keep it.

## The tables a transaction has written

`OrmDriver.writtenTables()` answers, inside a transaction, the lower-cased tables its statements have written so far
(`'all'` after a write that named no table, such as an `executeSql()` fragment), and `undefined` outside one. A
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

A query merged into another (`mergeBuilder()`, a to-one populate, a join callback) passes no marks: a package marks the
query that runs (authz-orm refuses its marks on a merged query). A filter that reaches the database through session
settings, as row level security does, does not mark either: the settings are part of the key (see "Session
settings"). A tenant filter does not mark: the tenant is a binding of the statement in row mode and a session setting
under row level security, and `@spinajs/tenancy-cache` adds it to every cache key.
