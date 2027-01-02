# Cache transparency

`cacheTransparency()` (`@spinajs/testing-orm/cache-transparency`) is the acceptance test of a query cache: a
cache may change the cost of a read, never its answer. It generates sequences of writes and reads with
fast-check and runs each read twice, once with the cache turned off and once through it. The two answers
must be deeply equal; a read the cache must refuse must be refused.

```ts
import { cacheTransparency } from '@spinajs/testing-orm/cache-transparency';

const report = await cacheTransparency({ subject, dialect: 'pglite', store: 'tiered' });
```

`subject` is the cache under test. The package imports no query cache:

| Member | With `@spinajs/cache-orm` |
|---|---|
| `cache(query, ttl)` | `query.cache({ ttl })` |
| `declare(model, declaration)` | `registerCacheable(model, declaration)`; the suite calls it before it boots its app |
| `refusal(error)` | `'opaque'` for `CacheOpaqueStatement`, `'untracked'` for `CacheUntrackedTable`, `'merged'` for `InvalidOperation` |
| `hits()` (optional) | the number of `cache.hit` counts |
| `wrap(query, ttl)` (optional) | `cache().wrap()` under the statement's key and tags (`SelectCachePlanner.plan()`, `statementKey`); outside a transaction only, as the query cache itself |

## What it generates

Models copied from the unit-of-work fixture (`CtClient`, `CtOrder`, `CtOrderItem`, `CtTag`, `CtOrderTag`,
`CtNode`) on the app's default connection. Writes: instance insert, update and destroy; a static insert of two
rows; a `save()` of a client with changed, removed and new orders and items; linking and unlinking a tag through
the undeclared junction; static `update().where()` and `destroy().where()`; transactions of up to four steps,
with savepoints, each of which may roll back. Steps of one transaction run one after another. Reads: lists,
lookups by key, partition lists, populated graphs (hasMany, belongsTo, many-to-many, a self relation), and four
reads the cache must refuse (raw SQL, an undeclared table, `.cache()` in a belongsTo populate callback, a
statement scoped to the user).

A read may also overlap a write: the read fetches its rows (or, for a populated read, its first child does), is
held at the driver, the write runs, the same read runs again, and the first is let go; both later reads must answer
what the database answers. When the subject offers `wrap`, the read `orders-wrapped` goes through `cache().wrap()`,
the form where single flight lives. After a write the cached read is the first statement, so an invalidation still
on its way cannot land before it.

Every sequence starts from the same rows and with cache keys of its own (a registered `CacheScope`), so no
entry of an earlier sequence is ever read. It reads the whole catalog once before its steps, so its writes meet
filled entries, and once after them.

## Counts and replay

| Variable | Default |
|---|---|
| `CACHE_TRANSPARENCY_RUNS` | 300 |
| `CACHE_TRANSPARENCY_SEED`, `CACHE_TRANSPARENCY_PATH` | seed 20261125, no path |

A failure prints the step, both answers, and fast-check's `seed` and `path`. Replay one failure in the test
that found it (the `it` titles start with `<dialect> <store>:`):

```bash
cd packages/cache-orm
CACHE_TRANSPARENCY_SEED=<seed> CACHE_TRANSPARENCY_PATH=<path> npm run test:transparency -- --grep "sqlite memory:"
```

Pull requests run the same 300 sequences for each dialect (sqlite, PGlite) and store (memory, tiered) every
time, plus two sqlite legs: the store `'slow'` and `cache.orm.bulkWrites: 'capture'`. The nightly workflow runs
10 000 sequences for each of these legs, from a seed that changes every night.

## Stores and options

`store` is `'memory'`, `'tiered'` (a memory tier over a second memory store) or `'slow'` (a memory store whose
bumps land a macrotask late, as a remote store's do). The report counts `overlaps`, the overlap steps whose read
was held across the write. The other options:

| Option | Default | Meaning |
|---|---|---|
| `runs` | `CACHE_TRANSPARENCY_RUNS`, else 300 | generated sequences; overrides the variable |
| `seed` | `CACHE_TRANSPARENCY_SEED`, else 20261125 | fast-check's seed; never combined with `CACHE_TRANSPARENCY_PATH` |
| `maxSteps` | 12 | longest sequence |
| `shrink` | `true` | shrink a failing sequence before reporting it |
| `examples` | none | sequences fast-check runs before the generated ones |
| `cache` | none | more of `cache.*`, laid over the suite's `ttlJitter` and `caches` |
| `register` | none | registers more services in the app's container |

## What it does not cover

No time passes inside a sequence: what a clock decides (an entry's lifetime, `swr`) is tested by `@spinajs/cache`
and by `packages/cache-orm/test/races/`, which checks the lifetime and the tag versions of an entry on each way it
reaches the store: `lookup` and `fill`, `wrap()`, and the refresh of `wrap()`, which `.cache({ swr })` also takes.
One process only: what happens between replicas is the fault suite of
`@spinajs/cache-orm` (`docs/cache-orm/04-guarantees.md`). Never generated: raw SQL invalidated with
`CachedModelInvalidator`, reads with `swr`, `consistency: 'strict'` or explicit `tags`, soft-deleted
models, a declared junction written through `sync()`, and a model on a second connection; the suites of
`@spinajs/cache-orm` and `@spinajs/cache` test those, this one does not.

Every run reads as one tenant and one user. Whether a cached answer of one tenant or user can reach another (a key
without the tenant's scope, or a kept statement that is filtered for a user) cannot show here. Other tests hold it:
`packages/tenancy-cache/test/scope.test.ts` (the tenant's cache scope), `packages/cache-orm/test/refusals.test.ts` (a
statement scoped to the user is not cached) and `packages/authz-orm/test/lists/principal-scope.test.ts` (authz marks
every statement it filters).
