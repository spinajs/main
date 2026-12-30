---
"@spinajs/cache-orm": minor
---

The service `CacheTagLog` owns the table `cache_tag_log`: the connections that hold it, whether it is there, and every read, write and clean-up. Inject it instead of calling the functions `tagLogDriver()`, `logDrivers()`, `declaredLogDrivers()`, `appendTags()`, `readAfter()`, `readSeqs()`, `lastSeqBefore()`, `hasTagLog()` and `pruneTagLog()`, which are gone:

```ts
// before
await pruneTagLog();
// after
@Autoinject(CacheTagLog) protected TagLog: CacheTagLog;
await this.TagLog.prune();
```

`prune()` takes no arguments: the retention is `cache.orm.tagLog.retentionHours`. `DbTagBus` gets its fields by injection, so resolve it from a container instead of `new DbTagBus()`; its method `logCreated()` is now `CacheTagLog.created()`.
