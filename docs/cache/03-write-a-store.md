# Write your own store

A `CacheStore` keeps the entries of a cache and the versions of their tags. Write one to keep them somewhere else than in memory or in Redis.

## How it works

1. A cache asks its store for the entry of a key with `get()`. The store says whether the versions in the entry are still the current ones.
2. On a miss the cache calls `versions()` for the tags, and only then computes the value.
3. It stores the value with `set()`, together with the versions of step 2.
4. An invalidation calls `bump()`. After that no version that was read before is valid, so every entry with one of these tags is a miss.

The entries are not searched and not deleted: a value from before the invalidation is not valid any more, also when it is stored after it.

## Configuration

Name the class of the store. All other keys of the cache are for the store: it gets them as `settings.raw`.

```json
{ "cache": { "caches": { "default": { "store": "SqliteCacheStore", "file": "./var/cache.db" } } } }
```

A store that several processes share can also be the lower tier of a [tiered store](01-bus-and-tiers.md#tiered-store): `"store": "TieredCacheStore", "lower": "SqliteCacheStore"`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| Store | `CacheStore`, a new instance for every cache | `MemoryCacheStore` | Extend `CacheStore`, register it with `@NewInstance()` and `@Injectable(CacheStore)`, and import the file before the first use of a cache |

| Method | What it has to do |
| --- | --- |
| `get(key, options)` | The entry and `valid`: whether the store holds exactly the version the entry has for each tag. `undefined` when there is no entry. `options.consistency` is `strict` or `eventual`; a store without a copy in memory answers both the same and can leave `options` out |
| `set(key, entry)` | Keep the entry for `ttlMs + swrMs`. It may already be invalid; do not check it. A store may keep an entry too long: the cache does not serve it after that time |
| `delete(key)` | Remove the entry |
| `versions(tags)` | One version per tag, in the order of `tags`. A tag without a version gets a new one |
| `bump(tags)` | Make every version of these tags that was read before invalid |
| `configure(settings, container)` | Optional. Called once, before the first use. Open the store here |
| `clearLocal()` | Optional. Drop what the store holds in the memory of this process. Called when messages of the bus may be lost |

### A store in a SQLite file

The processes on one host share the cache in one file. It needs Node.js 22.13 or later.

```ts sample title="src/sqlite-cache-store.ts"
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { CacheConfigError, CacheStore } from '@spinajs/cache';
import type { CacheEntry, CacheSettings, CacheStoreRead } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';

@NewInstance()
@Injectable(CacheStore)
export class SqliteCacheStore extends CacheStore {
  private db: DatabaseSync;
  private maxTtlMs: number;

  public override async configure({ name, raw, maxTtlMs }: CacheSettings): Promise<void> {
    if (typeof raw.file !== 'string') throw new CacheConfigError(`cache.caches.${name}.file must be the path of a file`);
    this.maxTtlMs = maxTtlMs;
    this.db = new DatabaseSync(raw.file);
    this.db.exec(`
      PRAGMA busy_timeout = 500;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS entry (key TEXT PRIMARY KEY, meta TEXT NOT NULL, value BLOB NOT NULL, ends INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS version (tag TEXT PRIMARY KEY, token TEXT NOT NULL, ends INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS entry_ends ON entry (ends);
      CREATE INDEX IF NOT EXISTS version_ends ON version (ends);
    `);
  }

  public async get(key: string): Promise<CacheStoreRead | undefined> {
    const row = this.db.prepare('SELECT meta, value FROM entry WHERE key = ? AND ends > ?').get(key, Date.now());
    if (row === undefined) return undefined;
    const entry: CacheEntry = { ...JSON.parse(String(row.meta)), value: row.value };
    const current = this.db.prepare('SELECT token FROM version WHERE tag = ?');
    return { entry, valid: entry.tags.every((tag, i) => current.get(tag)?.token === entry.versions[i]) };
  }

  public async set(key: string, { value, ...meta }: CacheEntry): Promise<void> {
    const now = Date.now();
    this.db.prepare('DELETE FROM entry WHERE ends <= ?').run(now);
    this.db.prepare('DELETE FROM version WHERE ends <= ?').run(now);
    this.db.prepare('INSERT OR REPLACE INTO entry (key, meta, value, ends) VALUES (?, ?, ?, ?)').run(key, JSON.stringify(meta), value, now + meta.ttlMs + meta.swrMs);
  }

  public async delete(key: string): Promise<void> {
    this.db.prepare('DELETE FROM entry WHERE key = ?').run(key);
  }

  public async versions(tags: readonly string[]): Promise<readonly string[]> {
    // The token of the tag, or a new one. No entry outlives maxTtl after this moment, so the token may go then.
    const take = this.db.prepare('INSERT INTO version (tag, token, ends) VALUES (?, ?, ?) ON CONFLICT (tag) DO UPDATE SET ends = excluded.ends RETURNING token');
    return tags.map((tag) => String(take.get(tag, randomUUID(), Date.now() + this.maxTtlMs)?.token));
  }

  public async bump(tags: readonly string[]): Promise<void> {
    const forget = this.db.prepare('DELETE FROM version WHERE tag = ?');
    for (const tag of tags) forget.run(tag);
  }
}
```

`bump()` only deletes the version. The next `versions()` gives the tag a new one, and an entry with the old one never matches again.

Limits of this example:

- `node:sqlite` is synchronous. While another process holds the write lock, the whole process waits, here up to 500 ms per statement.
- When several processes create the file at the same moment, some of them can find it locked. Such a call is a miss, and the next one opens the file again.
- It does not apply `maxEntries` and `maxBytes`, so the file grows until the entries end.

### Test your store

With `@spinajs/cache-orm`, [`cacheTransparency()`](../testing-orm/04-cache-transparency.md) of `@spinajs/testing-orm` makes 300 random sequences of writes and cached reads. It fails when a cached read answers something else than the database. The option `cache` puts your store in place of the one that `store` names:

```ts
await cacheTransparency({
  subject, // the query cache under test, see the page above
  dialect: 'sqlite',
  store: 'memory',
  cache: { caches: { default: { store: 'SqliteCacheStore', file: './var/test-cache.db' } } },
});
```

Import the file of the store in the test. A store without `@Injectable(CacheStore)` is registered with the option `register`. The suite runs in one process and lets no time pass, so test several processes and the end of an entry yourself.

## Important behaviour

- **Never give out a version twice.** Take a random token, not a counter: a counter that starts again after a restart makes old entries valid.
- **A tag without a version matches nothing.** The store may lose a version at any time. That costs a miss, never an old value.
- **A version is not empty and has no `|`.** The tiered store uses that character.
- **Reject when the store does not work.** The cache counts the error, logs it and computes the value. A `get()` that hides the error is a miss as well, but a `bump()` that hides it leaves old values valid.
- **A rejected `bump()` comes again.** The cache does not use the store in this process until the bump was accepted. The same tag twice costs one more miss.
- **Nobody disposes a store.** Keep a connection that has to be closed in a singleton service of its own, as `RedisCacheConnection` does.
- **`maxEntries` and `maxBytes` are for the store to apply.** It gets both in `settings`, with their defaults.
- **The key already holds the name of the cache and the segments of every scope.** Several caches can use one file or one server.
- **End a call that takes too long.** The cache has no time limit of its own.
- **Several processes, one store:** an invalidation is visible to all of them at once. A store with its entries in the memory of the process needs the [message bus](01-bus-and-tiers.md#the-message-bus) for that.
- **Throw `CacheConfigError` in `configure()` for a wrong setting.** An `InvalidOption` of `@spinajs/exceptions` reads as one too. Any other error counts as a failure of the store, and the next call opens it again.

## Related

- [Message bus and tiered stores](01-bus-and-tiers.md): invalidation across processes, a memory tier in front of a shared store.
- [Metrics and traces](02-metrics-and-traces.md): what the cache counts when a store fails.
- [`@spinajs/cache-redis`](../cache-redis/README.md): the store for several hosts.
