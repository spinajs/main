---
"@spinajs/cache-orm": patch
---

An invalidation made outside a write (`cache().invalidate(tags)`) is now reported when `cache.orm.tagLog.connection` names a connection the ORM does not have: it counts `cache.error` with `op: 'publish'` and a warning lists the known names. Before, it stayed in its own process without a word, and other processes kept old entries until their TTL.

The cache still starts with such a name, reads work, and a write still logs its tags on its own connection. A refusal at start would lose the tags of every write, and a process with the right name would then keep old entries.

The shipped value is `default`, which exists only when `db.DefaultConnection` is set. An application without a default connection names one of its own:

```ts
cache: { orm: { tagLog: { connection: 'main' } } }
```

That connection needs the table `cache_tag_log`.
