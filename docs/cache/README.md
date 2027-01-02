# `@spinajs/cache`

Named caches with tags, for values that are slow to compute. A read runs the computation once and stores the result. An invalidation names tags, and every entry with one of them is a miss from then on: at once in this process, and in the others through a shared store or a [message transport](01-bus-and-tiers.md#the-message-bus). Nothing is cached unless the application asks for it.

## Install

```sh
npm install @spinajs/cache
```

The cache `default` needs no configuration. It keeps its entries in the memory of the process.

## Features

| Feature | What it does |
| --- | --- |
| [Message bus and tiered stores](01-bus-and-tiers.md) | Invalidate in every process, put memory in front of a shared store, handle an outage |
| [Metrics and traces](02-metrics-and-traces.md) | See hits, misses, skips and failures of each cache |
| [Write your own store](03-write-a-store.md) | Write a store that keeps the entries somewhere else than in memory or Redis |
| [Recipes](recipes/README.md) | Cache a computation, invalidate on a write, serve stale values, cache per tenant |

## Quick start

```ts sample
import { anyTag, cache } from '@spinajs/cache';

interface Invoice {
  id: number;
  total: number;
}

declare function loadInvoices(customerId: number): Promise<Invoice[]>;
declare function saveInvoice(invoice: Invoice): Promise<void>;

export function invoicesOf(customerId: number): Promise<Invoice[]> {
  return cache().wrap(`customer:${customerId}:invoices`, { ttl: '5m', tags: [anyTag('invoice')] }, () => loadInvoices(customerId));
}

export async function changeInvoice(invoice: Invoice): Promise<void> {
  await saveInvoice(invoice);
  await cache().invalidate([anyTag('invoice')]);
}
```

`cache(name)` resolves nothing until its first call, so it may stand at module level. For an application in a container of its own, pass the container: `cache('default', container)`.

## Not in this package

No Redis: that store is in [`@spinajs/cache-redis`](../cache-redis/README.md). No cache of queries or of HTTP replies: see [`@spinajs/cache-orm`](../cache-orm/README.md) and [`@spinajs/cache-http`](../cache-http/README.md).

## Choose a store

A **cache** is what your code uses: a name with its settings. A **store** is where that cache keeps its entries and the versions of their tags. The key `caches.<name>.store` picks it, so each cache can have another one.

| Store | Where the entries are | An invalidation made in another process | Take it when |
| --- | --- | --- | --- |
| `MemoryCacheStore`, the default | In each process, gone after a restart | Arrives over the [message bus](01-bus-and-tiers.md#the-message-bus), when a transport is installed. Else the entry stays until it ends | One process, or several with a transport when an old value for a moment does no harm |
| `RedisCacheStore` of [`@spinajs/cache-redis`](../cache-redis/README.md) | In Redis, one copy for all processes | Is seen by the next read, without a transport | All processes must see an invalidation at once, or share what one of them computed |
| [`TieredCacheStore`](01-bus-and-tiers.md#tiered-store) | In memory, and in a shared store behind it | `eventual`: as with memory. `strict`: as with Redis | Values are read too often for a call to Redis each time |
| [Your own](03-write-a-store.md) | Where you put them | As you write it | Neither memory nor Redis fits |

- **Every memory cache has its own limits in every process.** Three caches with the defaults hold up to 3 x 128 MiB in each process. `maxBytes` counts keys and values only.
- **A memory store keeps the versions of at most `4 * maxEntries` tags.** Past that, the tags used longest ago lose their version, and their entries are misses. Raise `maxEntries` when most entries have many tags that no other entry has.
- **No store makes `wrap` compute once for all processes.** Two processes that miss at the same time both compute.
- **A Redis that is down gives misses,** so every call then computes its value. See [When a store fails](01-bus-and-tiers.md#when-a-store-fails).

## Tags and versions

An entry carries tags (`row:invoice:17`, `any:invoice`). Every tag has a version in the store. An entry stores the
versions its tags had **before** its value was computed, and a read returns it only while every one of them is still
current. `invalidate(tags)` moves the versions; it never searches for entries. So a value computed from old rows and
stored after the invalidation is stored already invalid.

A version is a token the store never handed out before. A store may lose one: the memory store forgets a version
`cache.maxTtl` after its last use (one hour by default), Redis may evict one, and a restart loses all. The tag then gets
a new token, and an entry that holds the lost one is a miss, never a stale hit.

`rowTag`, `partTag`, `anyTag` and `bulkTag` write the four tag kinds of a table from texts. For a model's key or
column value, take the text from `rowTagKey` and `tagValue` of `@spinajs/cache-orm`, the renderer its reads and
writes use, so that your tag is the one a write bumps.

## Reading and writing

| Call | What it does |
| --- | --- |
| `wrap(key, options, compute)` | The cached value, else the result of `compute()`, which is then stored |
| `get(key)` | A fresh value, else `undefined` |
| `lookup(key, options)` | A fresh or stale hit, or a miss with `fill(value, tags?)`. For a read and a write that are two calls |
| `set(key, value, options)` | Stores under the versions of this moment. For a value read earlier use `wrap` or `lookup` |
| `delete(key)` | Removes one entry of this cache |
| `invalidate(tags)` | Bumps the tags in every configured cache, also one the process has not used yet, and tells the other processes over the [message bus](01-bus-and-tiers.md#the-message-bus) |
| `versions(tags)` | The current version of each tag in the cache's store, or `undefined` when the store fails |

| Option | Meaning |
| --- | --- |
| `ttl` | How long the value is fresh: milliseconds or `'5m'`, above 0. Required |
| `swr` | How long after `ttl` the [stale value](#stale-while-revalidate) is still served. Default 0 |
| `tags` | The tags that make the entry invalid |
| `consistency` | `eventual` or `strict` for this read of a [tiered store](01-bus-and-tiers.md#tiered-store). `get` takes it too |
| `layer` | The label of this call in the [metrics](02-metrics-and-traces.md): `app` (the default), `orm` or `http`. Every call takes it |

### One computation per key

- `wrap` runs `compute()` once per key and per tag versions in this process. A concurrent caller waits for the running computation and gets its own copy.
- A caller does not wait for a computation that began before one of its tags was invalidated, or before the key was deleted or set. It computes itself, and only the newest computation of a key stores its entry. A `set` or a `delete` also keeps a running computation from storing its value.
- A failed `compute()` rejects every caller waiting on it and stores nothing. The next call computes again.
- While the store cannot tell the versions, every caller computes on its own.
- `undefined` and `null` are stored like any other value, so "not found" is cached too. `get` answers `undefined` for a miss and for a stored `undefined`; `lookup` tells them apart.

> [!WARNING]
> The cache sets no timeout. A `compute()` that never settles keeps every later caller of the key waiting, until a tag of it is invalidated or the key is deleted or set. Give the computation its own timeout, and never call `wrap` for a key from inside that key's `compute()`: it would wait for itself.

### Two calls instead of one

- The `fill` of a `lookup` stores under the versions read at the lookup, so an invalidation in between leaves the value invalid.
- A stale hit has a `fill` too. It claims nothing: the stale entry stays until a fill replaces it.
- **Tags only the value tells**, such as the owner of a row found by its key, go into `fill(value, tags)`. They are added to the tags of the lookup, and the value is stored only if the store heard no invalidation at all since the lookup, also none of another tag. In a busy process such a value is sometimes stored by a later request instead. Only the memory store can tell: under any other store, `fill` with tags stores nothing.
- A caller that learns its tags while it computes reads `versions(tags)` at each step and compares once more before
  `lookup(...).fill()`: equal readings mean no bump in between. `@spinajs/cache-http` stores its responses that way.

### Lifetimes

- `cache.maxTtl` (default `'1h'`) caps `ttl + swr`. It counts from the reading of the tag versions, however long the value took to compute and however late a `lookup` was filled.
- Every `ttl` is then shortened by a random fraction of itself up to `cache.ttlJitter` (default 0.1, at most 0.5), so
  that entries written together do not all end together. `ttlJitter: 0` keeps every `ttl` as given.
- Lifetimes are read from the wall clock (`Date.now()`). When the clock is set back, the memory store drops the entries
  written at a later time than now; in another store they live that much longer in real time, also past `cache.maxTtl`.
  An entry an invalidation made invalid stays invalid, because versions do not depend on the clock.

### Stale-while-revalidate

Between `ttl` and `ttl + swr`, `wrap` returns the stale value at once and one refresh runs in the background. The
refresh reads the tag versions before it computes and stores under them. A failed refresh is logged with
`op: 'refresh'` and keeps the stale value until the window ends; the next stale read starts another. An invalidated
value is never served, also inside its window, and a caller that misses after an invalidation does not wait for a
refresh that began before it.

### What `delete` does not reach

Where one of these matters, give the value a tag and invalidate the tag:

- The memory of other processes: a memory cache, or the memory tier of a tiered one, keeps its copy there until it ends.
- A computation of the key in another process, and a `fill` of a `lookup` made before the `delete`. Both can still store
  the old value.
- A store that refuses the `delete`, for example while it is down. The failure is counted and logged, and the entry can be
  read again once the store is back. A refused invalidation is kept and sent again.

### Transactions

The cache knows no ORM transaction. Called inside one, `wrap`, `get` and `lookup` can answer a value from before the
transaction's own writes, and a miss there stores what the transaction sees, also rows a rollback then removes. Inside a
transaction, read the database instead, as the query cache does ([Reads, Transactions](../cache-orm/01-reads.md#transactions)).

## Values

Values are stored with `node:v8`: `Date`, `Buffer`, `BigInt`, `Map` and `Set` come back as they were, and every read
gets its own copy. A function, a symbol or an instance of a class (which would come back without its methods) is
refused with `CacheValueNotSerializable`. Bytes that cannot be read back are a miss.

## Keys

`hashKey(parts)` is the SHA-256, base64url, of a type-tagged text of `parts`. Equal parts give one key, so `get`, `wrap`
and `delete` by a key reach the entry however its parts were built (`invalidate` works by tags and takes no key):

- a string by its value: one cut from Polish text, rebuilt by `split`, `replace` or a `Buffer`, hashes as a literal.
  The NFC and NFD forms of `é` are different strings and give different keys: normalise first (`s.normalize('NFC')`)
  when the input can come in either form;
- object keys, `Map` entries and `Set` items in any order; a property that holds `undefined` as a missing one;
- `-0` as `0`, `NaN` as `NaN`, a `Date` by its time, a `Buffer` as a `Uint8Array` of the same bytes. A typed array is
  keyed by its kind and its bytes, so `new Float64Array([-0])` and `new Float64Array([0])` are two keys.

Only own enumerable string keys count: symbol keys, non-enumerable properties and extra properties on an array or on a
`Map` subclass are ignored, so `{ [sym]: 1 }` and `{}` share a key.

Parts of different types never share a key: `1`, `1n` and `'1'` are three keys, `['a', 'b']`, `['ab']`, `['a,b']` and
`['a","b']` are four, and `undefined` and `null` are two.

A function, a symbol, an instance of a class and a cyclic object are refused with `InvalidArgument`, which names the
part (`$[0].id`) and says what to pass instead: a plain value, such as `dt.toISO()` or `dt.toMillis()` for a luxon
`DateTime`, or a model's primary key. An instance is not hashed by its fields: two classes with equal fields would share
a key, and state an instance keeps inside itself changes its fields (a luxon `DateTime` fills lazy caches when
`.weekNumber` or `.toFormat()` is read, so a field-by-field hash of it changes). A cycle has no value to compare. A
plain object made in another realm (`node:vm`) or by `Object.create(proto)` is refused too.

```ts
const key = hashKey(['users', sql, bindings]);
await cache().wrap(key, { ttl: '5m', tags: [anyTag('users')] }, () => run(sql, bindings));
```

The cost grows with the size of the parts and with sorting object, `Map` and `Set` entries. Measured per call: a
typical key (three short strings and a three-key object) takes 8 µs, 1.7x faster than `v8.serialize` plus SHA-256 of
the same parts; a 10 kB string with a 1,000-entry object takes 1.1 ms, 3x to 6x slower; an object of 1,000, 4,000 or
16,000 entries takes 0.8, 3.6 or 25 ms. Hash a statement and its bindings, not a result set.

## Scope

Every registered `CacheScope` adds segments to every key (a tenant scope adds the tenant, for example). A scope that
answers `null` turns caching off for that call: `wrap` computes, nothing is stored. A key holds each scope's class
name and the count of its segments, so no two scopes, and no two processes that register different scopes, share an
entry by accident.

```ts
class TenantScope extends CacheScope {
  public segments(): readonly string[] | null {
    return [`tenant:${currentTenantId()}`];
  }
}

DI.register(TenantScope).as(CacheScope);
```

Register a scope as a class, in the root container. A scope registered as a factory, or a `@NewInstance()` class, is
not asked, so its segments are in no key.

## Failures

- **A failing store is a miss.** The error is logged on the logger `cache`, and the value is computed and returned. A store
  whose `configure` fails (it cannot connect, say) is such a failure too, and is opened again on the next call.
- **A store that keeps failing is skipped for a while,** and an invalidation it refused is sent again before it is used. See
  [When a store fails](01-bus-and-tiers.md#when-a-store-fails).
- **An invalidation never throws.**
- **A mistake in the configuration throws.** A cache or store that is not named correctly throws `CacheConfigError`, and so
  does a `configure` that throws it or an `InvalidOption`.
- **A store that this process cannot open misses its invalidations.** This is a configured cache whose package is not imported
  here. It is logged once.
- **The cache sets no time limit of its own.** A `CacheStore` ends a call that takes too long and rejects it, as
  `RedisCacheStore` does after `cache.redis.commandTimeout`. A call that never ends holds its caller.

## Configuration

```json
{
  "cache": {
    "maxTtl": "1h",
    "ttlJitter": 0.1,
    "caches": { "default": { "store": "MemoryCacheStore", "maxEntries": 50000, "maxBytes": 134217728 } }
  }
}
```

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `cache.maxTtl` | duration | `'1h'` | above 0 | Cap of `ttl + swr`, counted from the reading of the tag versions |
| `cache.ttlJitter` | number | `0.1` | 0 to 0.5 | Every `ttl` is shortened by a random fraction of itself up to this |
| `cache.breaker.failures` | integer | `5` | 1 or more | Store failures in a row after which the store is not called for `breaker.resetAfter` |
| `cache.breaker.resetAfter` | duration | `'10s'` | above 0 | How long that lasts before one call is tried |
| `cache.caches.<name>.store` | string | `MemoryCacheStore` | Class name of a registered `CacheStore` | The [store](#choose-a-store) of the cache |
| `cache.caches.<name>.maxEntries` | integer | `50000` | 0 or more | Entries a memory store holds; the least recently used goes first, `0` holds nothing |
| `cache.caches.<name>.maxBytes` | integer | `134217728` | 0 or more | Bytes of values and keys a memory store holds; a value above it alone is not stored |
| `cache.caches.<name>.consistency` | string | `eventual` | `eventual`, `strict` | What a read of a [tiered store](01-bus-and-tiers.md#tiered-store) asks |
| `cache.caches.<name>.upper` | string | `MemoryCacheStore` | `MemoryCacheStore` or a class that extends it | The memory tier of a `TieredCacheStore` |
| `cache.caches.<name>.lower` | string | none | Class name of a `CacheStore` that is not tiered | The shared store behind it. A `TieredCacheStore` needs it |

A duration is text such as `'5m'`, or milliseconds. The other keys of an entry belong to its store.

The cache `default` exists without an entry; every other name must be listed under `cache.caches`. A name that is not
listed throws `CacheConfigError` on use and is not kept, so a name built per call holds no memory afterwards. A name with
`.`, `[` or `]` is refused at start. List every cache in the shared configuration, not in a configuration branch: an
invalidation from outside the branch does not reach a cache that only the branch lists. `CacheService.settings(name)`
gives the settings of a listed cache and throws for another name, without opening the store.

## Related packages

- [`@spinajs/cache-redis`](../cache-redis/README.md): the store in Redis, and a message transport over Redis.
- [`@spinajs/cache-orm`](../cache-orm/README.md): caches selects and invalidates them when the ORM writes.
- [`@spinajs/cache-http`](../cache-http/README.md): caches whole JSON replies of GET routes.
- [`@spinajs/tenancy-cache`](../tenancy-cache/README.md): puts the tenant into every key.
- [`@spinajs/message-bus`](../message-bus/README.md): carries an invalidation to the other processes.
