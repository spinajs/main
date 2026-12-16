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

## What it generates

Models copied from the unit-of-work fixture (`CtClient`, `CtOrder`, `CtOrderItem`, `CtTag`, `CtOrderTag`,
`CtNode`) on the app's default connection. Writes: instance insert, update and destroy; a `save()` of a client
with changed, removed and new orders and items; linking and unlinking a tag through the undeclared junction;
static `update().where()` and `destroy().where()`;
transactions of up to four steps, with savepoints, each of which may roll back. Steps of one transaction run
one after another. Reads: lists, lookups by key, partition lists, populated graphs (hasMany, belongsTo,
many-to-many, a self relation), and four reads the cache must refuse (raw SQL, an undeclared table, `.cache()`
in a belongsTo populate callback, a statement scoped to the user).

Every sequence starts from the same rows and with cache keys of its own (a registered `CacheScope`), so no
entry of an earlier sequence is ever read.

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
time, plus one sqlite leg with `cache.orm.bulkWrites: 'capture'`. The nightly workflow runs 10 000 sequences for each
dialect and store and for the capture leg, from a seed that changes every night.

Options of `cacheTransparency()` besides `subject`, `dialect` and `store`:

| Option | Default | Meaning |
|---|---|---|
| `runs` | `CACHE_TRANSPARENCY_RUNS`, else 300 | generated sequences; overrides the variable |
| `seed` | `CACHE_TRANSPARENCY_SEED`, else 20261125 | fast-check's seed; never combined with `CACHE_TRANSPARENCY_PATH` |
| `maxSteps` | 12 | longest sequence |
| `shrink` | `true` | shrink a failing sequence before reporting it |
| `cache` | none | more of `cache.*`, laid over the suite's `ttlJitter` and `caches` |
| `register` | none | registers more services in the app's container |

## What it does not cover

Every step runs alone and no time passes: a read never overlaps a write, no store is slow or loses a tag
version, and the clock never reaches `cache.maxTtl`.
