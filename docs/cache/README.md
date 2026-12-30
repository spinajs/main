# @spinajs/cache

Named caches for a SpinaJS application. Nothing is cached unless the application asks for it.

A **cache** is what your code uses: a name with its settings. It gives an entry its key, scope and lifetime, runs a
computation once, turns values into bytes and counts. A **store** is where a cache keeps bytes and tag versions: memory,
Redis, or your own class.

## Tags and versions

An entry carries tags (`row:invoice:17`, `any:invoice`). Every tag has a version in the store. An entry stores the
versions its tags had **before** its value was computed, and a read returns it only while every one of them is still
current. `invalidate(tags)` moves the versions; it never searches for entries. So a value computed from old rows and
stored after the invalidation is stored already invalid.

A version is a token the store never handed out before. A store may lose one (the memory store forgets a version
`cache.maxTtl` after its last use, one hour by default; Redis may evict one; a restart loses all): the tag then gets a
new token, and an entry that holds the lost one is a miss, never a stale hit. An entry ends at most `cache.maxTtl`
after its versions were read, however long its value took to compute and however late a `lookup` was filled.

```ts
import { cache, rowTag, anyTag } from '@spinajs/cache';

const invoices = await cache().wrap(`customer:${id}:invoices`, { ttl: '5m', tags: [anyTag('invoice')] }, () => loadInvoices(id));
await cache().invalidate([rowTag('invoice', '17'), anyTag('invoice')]);
```

`rowTag`, `partTag`, `anyTag` and `bulkTag` write the four tag kinds of a table from texts. For a model's key or
column value, take the text from `rowTagKey` and `tagValue` of `@spinajs/cache-orm`, the renderer its reads and
writes use, so that your tag is the one a write bumps. `CacheKeys.hash(parts)` turns long or structured
parts into a key.

## Reading and writing

| Call | What it does |
| --- | --- |
| `wrap(key, options, compute)` | The cached value, else `compute()`, run once per key and per tag versions in this process: a concurrent caller waits for a running computation of the key and gets its own copy, but only when no tag of it was invalidated, and the key was not deleted or set, since that computation began; otherwise it computes itself, and only the newest computation of a key stores its entry. A failed `compute()` rejects every caller waiting on it and stores nothing; the next call computes again. While the store cannot tell the versions, every caller computes on its own. The cache sets no timeout: a `compute()` that never settles keeps every later caller of the key waiting until a tag of it is invalidated or the key is deleted or set, so give the computation its own timeout, and never call `wrap` for a key from inside that key's `compute()`, which then waits for itself. |
| `get(key)` | A fresh value, else `undefined`. |
| `lookup(key, options)` | A fresh or stale hit, or a miss with `fill(value)`, which stores under the versions read at the lookup. A stale hit has a `fill` too; it claims nothing, and the stale entry stays until a fill replaces it. For a read and a write that are two calls. |
| `set(key, value, options)` | Stores under the versions of this moment. A computation of the key that already runs in this process no longer stores its value. |
| `delete(key)`, `invalidate(tags)` | Removes one entry, and a computation of the key that already runs in this process no longer stores its value; bumps tags in every configured cache of the process, also one the process has not used yet, and tells the other processes over the [message bus](01-bus-and-tiers.md#the-message-bus). |

Options: `ttl` (milliseconds or `'5m'`, above 0), `swr`, `tags`. `cache.maxTtl` (default `'1h'`) caps `ttl + swr`,
and every `ttl` is then shortened by a random fraction of itself up to `cache.ttlJitter` (default 0.1, at most 0.5),
so that entries written together do not all end together. `ttlJitter: 0` keeps every `ttl` as given.

Two more options, which `get`, `delete` and `invalidate` take too: `consistency` overrides the one of the cache for this
read, and only a [tiered store](01-bus-and-tiers.md#tiered-store) tells the two apart; `layer` is the
[label of the metrics](02-metrics-and-traces.md) of this call.

**What `delete` does not reach.** Where one of these matters, give the value a tag and invalidate the tag:

- The memory of other processes: a memory cache, or the memory tier of a tiered one, keeps its copy there until it ends.
- A computation of the key in another process, and a `fill` of a `lookup` made before the `delete`. Both can still store
  the old value.
- A store that refuses the `delete`, for example while it is down. The failure is counted and logged, and the entry can be
  read again once the store is back. A refused invalidation is kept and sent again.

**Transactions.** The cache knows no ORM transaction. Called inside one, `wrap`, `get` and `lookup` can answer a
value from before the transaction's own writes, and a miss there stores what the transaction sees, also rows a
rollback then removes. Inside a transaction, read the database instead, as the query cache does
([Reads, Transactions](../cache-orm/01-reads.md#transactions)).

**Stale-while-revalidate.** Between `ttl` and `ttl + swr`, `wrap` returns the stale value at once and one refresh
runs in the background; it reads the tag versions before it computes and stores under them. A failed refresh is
logged with `op: 'refresh'` and keeps the stale value until the window ends; the next stale read starts another. An
invalidated value is never served, also inside its window, and a caller that misses after an invalidation does not
wait for a refresh that began before it.

Lifetimes are read from the wall clock (`Date.now()`). When the clock is set back, entries live that much longer in
real time, also past `cache.maxTtl`; an entry an invalidation made invalid stays invalid, because versions do not
depend on the clock.

`versions(tags)` answers the current version of each tag in the cache's store, or `undefined` when the store fails. A
caller that learns its tags while it computes reads them at each step and compares once more before `lookup(...).fill()`:
equal readings mean no bump in between. `@spinajs/cache-http` stores its responses that way.

## Values

Values are stored with `node:v8`: `Date`, `Buffer`, `BigInt`, `Map` and `Set` come back as they were, and every read
gets its own copy. A function, a symbol or an instance of a class (which would come back without its methods) is
refused with `CacheValueNotSerializable`. Symbol keys of an object are left out without an error. Bytes that cannot be
read back are a miss.

## Keys

`hash(parts)` of the service `CacheKeys` is the SHA-256, base64url, of a type-tagged text of `parts`. Equal parts give one key, so `get`, `wrap`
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
@Singleton()
export class UserQueries {
  @Autoinject()
  protected Keys: CacheKeys;

  public select(sql: string, bindings: unknown[]) {
    const key = this.Keys.hash(['users', sql, bindings]);
    return cache().wrap(key, { ttl: '5m', tags: [anyTag('users')] }, () => run(sql, bindings));
  }
}
```

Outside a class made by the container, use `DI.resolve(CacheKeys).hash(parts)`.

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

## Services and extension points

| Service | DI token and lifetime | What it does | How to replace or extend |
| --- | --- | --- | --- |
| Cache | `NamedCache`, a new instance for every cache name | The calls of the table above | Extend `NamedCache` and call `register(MyCache).as(NamedCache)`. All caches of the container are then made from your class |
| Values | `CacheCodec`, one instance | Turns a value into bytes and back, and refuses one that would not come back as it was | Extend `CacheCodec` and call `register(MyCodec).as(CacheCodec)`. Processes that share a store need the same one |
| Keys | `CacheKeys`, one instance per container | `hash(parts)`, and the key of an entry in its store | Add segments with a `CacheScope` instead of replacing it |
| Scope | `CacheScope`, every registered class | Adds segments to every key, or turns caching off | Extend `CacheScope` and register it, see [Scope](#scope) |
| Store | `CacheStore`, a new instance for every cache name | Keeps the bytes and the tag versions | [Write your own store](03-write-a-store.md) and name it in `caches.<name>.store` |

Register a replacement before the first use of a cache. In a child container it counts for the caches of that container.

## Failures

A failing store is a miss: the error is logged on the logger `cache` and the value is computed and returned. A store
whose `configure` fails (it cannot connect, say) is such a failure too, and is opened again on the next call. A cache
or store the configuration does not name correctly throws `CacheConfigError`, and so does a `configure` that throws it
or an `InvalidOption`.

The cache sets no time limit of its own: a `CacheStore` ends a call that takes too long and rejects it, as
`RedisCacheStore` does after `cache.redis.commandTimeout`. A call that never ends holds its caller.

An invalidation never throws. A store that refuses a bump is not read or written by this process until the bump was
sent to it (see [Message bus and tiered stores](01-bus-and-tiers.md)); the failure is logged with `op: 'bump'`. A bump that
comes while the store cannot be opened is sent to it the same way once it opens. A configured cache whose
store cannot be opened in a process (its package is not imported there) is logged once, and invalidations of that
process do not reach it.

See [Message bus and tiered stores](01-bus-and-tiers.md) for invalidation across processes and a shared store.
See [Metrics and traces](02-metrics-and-traces.md) for what a cache counts, and for the breaker that skips a store
that keeps failing.

See [Write your own store](03-write-a-store.md) to keep the entries somewhere else than in memory or in Redis.

See [Recipes](recipes/README.md) for task-first guides.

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

| Key | Default | Meaning |
| --- | --- | --- |
| `maxTtl` | `'1h'` | cap of `ttl + swr`, counted from the reading of the tag versions |
| `ttlJitter` | `0.1` | every `ttl` is shortened by a random fraction of itself up to this, 0 to 0.5 |
| `breaker.failures` | `5` | store failures in a row after which the store is not called for `breaker.resetAfter` |
| `breaker.resetAfter` | `'10s'` | how long that lasts before one call is tried |
| `caches.<name>.store` | `MemoryCacheStore` | class name of the `CacheStore`, such as [your own](03-write-a-store.md) |
| `caches.<name>.maxEntries` | `50000` | entries a memory store holds; the least recently used goes first, `0` holds nothing |
| `caches.<name>.maxBytes` | `134217728` | bytes of values and keys a memory store holds; a value above it alone is not stored |
| `caches.<name>.consistency` | `eventual` | `eventual` or `strict`, for a [tiered store](01-bus-and-tiers.md#tiered-store) |
| `caches.<name>.upper`, `.lower` | `MemoryCacheStore`, none | the two tiers of a `TieredCacheStore` |

Durations are text such as `'5m'` or milliseconds. The other keys of an entry belong to its store.

The cache `default` exists without an entry; every other name must be listed under `cache.caches`. A name that is not
listed throws `CacheConfigError` on use and is not kept, so a name built per call holds no memory afterwards. A name with
`.`, `[` or `]` is refused at start. The list of caches is read once, when the first cache is used, in the
configuration branch of that moment. `CacheService.settings(name)` gives the settings of a listed cache and throws for
another name, without opening the store.
