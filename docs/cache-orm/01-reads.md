# Reads

What a select reads, the tags a cached result of it carries, and its key. These are select builder methods that exist
once the application imports `@spinajs/cache-orm` before the Orm boots; without the import the builder has none of them.

```ts
import '@spinajs/cache-orm';

Order.query().whereIn('Id', [2, 1, 2]).readSet();
// { tables: [{ table: 'order', kind: 'row', keys: ['2', '1'] }], opaque: false }

Order.where('client_id', 5).cacheTags({ partitions: (table) => (table === 'order' ? ['client_id'] : undefined) });
// ['part:order:client_id=5', 'bulk:order']

await Order.where('Id', 1).cacheKey();
// a hash of the connection name, the compiled statement, its bindings and the session settings in scope
```

| Method | Returns |
|---|---|
| `cache(options)` | the same builder, its rows cached (see [Asking for a cache](#asking-for-a-cache)) |
| `readSet(options?)` | `ReadSet`: the tables the select reads and how narrowly, `opaque` when that cannot be told |
| `cacheTags(options?)` | the tags of every table read, table names lower-cased: `row:<t>:<key>` and `bulk:<t>` for a `row` read, `part:<t>:<column>=<value>` and `bulk:<t>` for a `part` read, `any:<t>` otherwise; `undefined` for an opaque read set |
| `cacheKey()` | the key of a cached result before a named cache adds its name and scope segments; equal for the same connection, statement, bindings and session settings. It is taken as the builder stands; the entry of `.cache()` is keyed after the query middlewares ran, so a filter they add changes it |

The tag formats are `rowTag`, `partTag`, `anyTag` and `bulkTag` of [`@spinajs/cache`](../cache/README.md). The four
methods exist on select builders only. `readSet()` and `cacheTags()` compile the select.

## Declaring a model

`@Cacheable(options?)` (or `registerCacheable(Model, options?)` for a model of another package) declares the model's
table cacheable. Only such tables are tracked: their writes invalidate entries, and only statements on them may be
cached.

```ts
import { Cacheable } from '@spinajs/cache-orm';

@Connection('default')
@Model('invoice')
@Cacheable({ ttl: '10m', partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {}
```

| Option | Meaning |
|---|---|
| `ttl` | With it, lookups by primary key (`Model.get(id)`, `where(key, id)`) are cached for that long. Without it the model is only tracked. Milliseconds or a duration such as `'5m'`, above 0. |
| `partitionBy` | Columns a list may be cached by: a foreign key, a tenant column. A list filtered by `column = value` keeps its entry when another value's rows change. |
| `cache` | The cache of `cache.caches` its lookups use, and the default of `.cache()` on its statements. |

An unknown option or a value of the wrong shape throws `InvalidArgument` when the class is declared, and so does a
second declaration of one class with other options. A declaration made after the application booted throws
`InvalidOperation`: declare cacheable models before the application boots. A declared class that maps a table but is
not an Orm model throws `CacheUnlistedModel` before the first statement after the boot runs, because its statements
would run as the listed model it extends and their writes would not invalidate; give it its own `@Model()`. A subclass
with its own `@Model()` inherits the declaration of its nearest declared ancestor and is tracked on its own table, so
`.cache()` works on it and its writes invalidate; a subclass without its own `@Model()` maps its ancestor's table.
The table of a declaration is the model's table name in lower case, the spelling of every tag.

The package reads its settings from `cache.orm`; every key is optional. A value that is not allowed stops the
application at boot. The keys of `cache.orm.tagLog` are under [the tag log](03-tag-log.md#settings).

| Key | Type | Default | Allowed values | Meaning |
|---|---|---|---|---|
| `cache.orm.onOpaque` | string | `throw` | `throw`, `skip` | what `.cache()` does on a statement whose reads cannot be described ([What is refused](#what-is-refused)) |
| `cache.orm.bulkWrites` | string | `table` | `table`, `capture` | a bulk update or delete bumps the whole table, or the rows [the write capture](02-invalidation.md#bulk-writes-through-the-write-capture) reads |
| `cache.orm.replicaGuardMs` | integer | 5000 | 0 or more | a miss this soon after an invalidation of one of its tags reads the primary; `0` turns it off ([Replicas](#replicas)) |

## Asking for a cache

`.cache({ ttl, swr?, tags?, cache?, consistency? })` on a select caches its rows. It also applies to the statement's
populate selects, each cached under its own key and tags. `ttl` and `swr` are milliseconds or durations such as
`'5m'`; `cache` names a cache of `cache.caches` (default: the model's `cache`, else `default`). An
option that is not valid throws `InvalidArgument` at the call. `consistency` overrides, for this read, the setting
of a [tiered store](../cache/01-bus-and-tiers.md#tiered-store): `'strict'` reads past its memory tier. A hit answers
fresh rows, which the ORM hydrates into new model instances; changing them does not change the entry.

```ts
const open = await Invoice.where('customer_id', 5).orderBy('Id').cache({ ttl: '5m' });
```

`.cache()` stores what was asked in `query.Context.cache`. `clone()` copies it, so a clone is cached like its original;
a second `.cache()` on one builder replaces the first. `.cache()` in the populate callback of a hasMany relation caches
that relation's select alone, under its own key and tags.

## What a select reads

`query.readSet(options?)` describes the compiled select (it calls `toDB()`; inside a result cache's `lookup` that
costs nothing):

- `tables`: one entry per table. The main table is `row` (a lookup by the model's one-column primary key: `keys`),
  `part` (a top-level `AND` term `column = value` or `column IN (values)`: `column` and `values`) or `any`. A group of
  `AND` terms counts as top level, a negated group and a top-level `OR` do not, and conditions a populated to-one
  relation brought in restrict the joined table, not the main one. Every joined table is `any`; a table read twice is
  `any`. A to-many or many-to-many populate is not part of the parent's reads: its own select reaches the result cache port.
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
(a JSON array of the part texts for a composite key). The read set uses them, and a cache renders the `key` of a write hint (`query.Context.writeHints`) with
`rowTagKey`, so a read and a write of one value name one tag.

| Value | Text |
|---|---|
| a finite number, a bigint | its decimal text: `5`, `5.5`, `10` |
| a string that is a number in canonical form | the string: `'5'` names the tag of `5` |
| a string that is a number written another way (`'05'`, `' 5'`, `'5 '`, `'5.0'`, `'1e3'`) | none |
| any other string | folded: trailing whitespace removed, then lower case (`toLowerCase()`, the same in every locale); a uuid with braces, in upper case, without hyphens or with a hyphen after any group of four digits becomes `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| `null`, `undefined`, a boolean, a date, a `Buffer` or other binary value, an object, `NaN`, an infinity | none |

A value without a text never makes a `row` or `part` read, and a cache can only treat a write of it as a write of the
whole table.

On a column with a converter the text is that of the model's value, not of the stored one: with a status stored as `1`
and read as `'open'`, `where('Status', 'open')` and an insert of `'open'` both name `Status=open`, and a `@Uuid()`
column is named by its uuid text. A stored value the converter cannot read counts as one without a text.

When the stored value has a text of its own, as the `1` above, read the column through the model and write the value in a
`where()` as the model holds it. An insert does not drop a list read by the stored value (`where('Status', 1)`), whether
through the model, a select without a model or another model of the table without that converter: it lives until its TTL.
An update or delete without a model that names a row by such a stored key does not drop a cached lookup of that row.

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
- a binary key (`BINARY(16)`, `bytea`) without a converter: it has no text, so its reads are never `row` reads and its
  writes are blind;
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

## Keys and tags of a cached select

The key is the connection, the compiled SQL, its bindings and the session settings, after every query middleware ran,
so an authz or tenant filter is part of it. The tags are those of `cacheTags()` with the declared `partitionBy` columns
as the only partitions (`part` reads on other columns become `any`), and every table read must be `@Cacheable`. `tags`
adds the author's own tags.

Who is asking enters the key, or keeps the statement out of the cache:

- **Tenant, by the statement.** A tenant filter is a binding, the tenant of a row security policy is a session setting,
  and a tenant with a connection of its own is a connection name. All three are in the key above.
- **Tenant, by the scope.** Every [`CacheScope`](../cache/README.md#scope) adds its segments to the key.
  [`@spinajs/tenancy-cache`](../tenancy-cache/README.md) adds the tenant. Code that runs across all tenants caches nothing.
- **Principal.** The current user is never a part of the key. A statement a user filter marks in
  `query.Context.principalScopes` is [refused](#what-is-refused). A filter that depends on the user and does not
  mark the statement is cached under its SQL and bindings alone: see
  [what such a filter has to do](../orm/27-query-result-cache.md#principal-scoped-statements).

Tags name no tenant: a write of one tenant drops the entries of other tenants that carry the same tag. That costs misses.

## What is refused

| Statement with `.cache()` | Result |
|---|---|
| reads a table no model declares cacheable, also only joined | `CacheUntrackedTable` |
| holds a raw fragment, a sub-select, a CTE or a relation callback, and names no `tags` | `CacheOpaqueStatement`; with `cache.orm.onOpaque: 'skip'` it runs uncached and `cache.skip` is counted |
| is scoped to the principal (`query.Context.principalScopes` is set: authz's `.accessible()`, `.withAccess()`, `.withFields()`, `.within()`, any other package that adds its name there, or a sub-query that is scoped) | `CacheOpaqueStatement` naming the sources, also with `tags`: a result that depends on the current user cannot be cached |
| is written in the populate callback of a belongsTo or many-to-many relation, or in a join callback | `InvalidOperation` when the statement is built: that query is merged into another statement and never runs on its own. Call `.cache()` on the statement it is merged into |

Each message names the line that called `.cache()`. A populate select that only inherited `.cache()` never throws: it
runs uncached and `cache.skip` is counted with the reason (`untracked`, `opaque` or `principal`).

`spinajs build` reports the refusals it can see in the source as `CACHE005` warnings, and `spinajs doctor` repeats them, so most of them fail CI before they fail a request (see [the doctor rules](../compiler/doctor.md)).

## Transactions

Inside a transaction the cache is not used: a select there is neither answered from the cache nor stored in it, and
`cache.skip` is counted with `reason: 'transaction'`. That holds for your own `transaction()`, a savepoint inside it,
the transaction of `save()` and one the ORM opens for a query middleware. The cost: a read inside a transaction always
reaches the database. The reason: at REPEATABLE READ (MySQL's default) the database promises the same answer for the
same read during the transaction, and at SERIALIZABLE Postgres checks every read for conflicts; a cached answer is a
read the database never sees and may be newer or older than the transaction's snapshot. Read outside the transaction
what may come from the cache.

A statement that may not be cached throws inside a transaction as it does outside. The ORM skips the cache there by
itself; the count and the refusals come from a query middleware that looks at every statement with `.cache()`, with
these exceptions:

- a populate select that only inherited `.cache()` and a lookup by key of a model with a `ttl` are not counted;
- a principal scope that a statement takes over from a scoped sub-query is set after the query middlewares ran, so
  inside a transaction it is not refused; outside one it is;
- a `cache` option naming a cache that `cache.caches` does not configure throws `CacheConfigError` only outside a
  transaction.

## The primary

The cache is never used for these selects, and `.cache()` on one caches nothing. Outside a transaction nothing is
counted either; inside one the count and the refusals of [Transactions](#transactions) apply:

- a select marked `onPrimary()`, or with a row lock (`forUpdate()`, `forShare()`), and its populate selects;
- the pages of a stream;
- a select of a migration step.

## Replicas

A miss within `cache.orm.replicaGuardMs` (default 5000) of an invalidation of one of its tags that this process saw
reads the primary, so a lagging replica cannot refill the entry with old rows. `0` turns the guard off. The guard
starts with the cache service. Writes a migration or a seed makes to a cacheable table count as well, so right after
boot the tags they touched read the primary for `replicaGuardMs`.

## Staleness

With `swr`, a value older than `ttl` is served for up to `swr` more while one refresh per key runs in the background.
The refresh runs the statement that was served, as its middlewares left it, on the connection's primary (the builder's
own driver; the replica router is not asked), without hooks or hydration.

## Lookups by key

A lookup by primary key of a model declared with a `ttl` (`Model.get(id)`, `where(key, id)`, `whereIn(key, ids)`) is
cached for that long without `.cache()`, tagged with its rows. More `AND` conditions beside the key do not change that.

Without `.cache()` these run uncached, without an error and without a count:

- a lookup by a composite key, or by a key value [without a text](#the-text-of-a-value-in-a-tag);
- a lookup that reads a second table, such as one with a join or a populated to-one relation;
- a lookup with a raw fragment or a sub-select;
- a lookup scoped to the principal.

The last two are [refused](#what-is-refused) with `.cache()`.

## Failures

A failing store, a failing scope provider or any other error of the cache makes the statement run as if nothing were
cached; `cache.error` is counted with `layer: 'orm'`. A configuration error of the cache (`CacheConfigError`, for
example a `cache` option naming a cache that `cache.caches` does not configure) and the refusals above are thrown.

The ORM finds this package's result cache in its container once, at boot. A class registered as `QueryResultCache`
after the Orm booted hides it, and then every select runs uncached: each statement with `.cache()` and each select on a
model with a `ttl` counts, when it runs, `cache.error` with `op: 'port'`, and one warning names the class. Register one
result cache, before the boot.
