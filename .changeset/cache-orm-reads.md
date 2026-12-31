---
"@spinajs/cache-orm": minor
---

`@spinajs/cache-orm`: `.cache({ ttl, swr?, tags?, cache?, consistency? })` caches the raw rows of a select in `@spinajs/cache`, keyed by the connection, the compiled statement, its bindings and the session settings, and tagged by what it reads (the rows by key, a declared partition, or the table). A statement on a table that is not cacheable throws `CacheUntrackedTable`; one whose reads cannot be described throws `CacheOpaqueStatement` unless it names its tags; `.cache()` on a query merged into another statement throws `InvalidOperation`. A failure of the cache is a miss. The service `SelectCachePlanner` makes the decision: `plan(query)` answers the cache, options and tags of a select or throws the refusal, `describe(query)` what the select reads. When the ORM does not consult this package (a `QueryResultCache` class registered after the Orm booted), every `.cache()` counts `cache.error` with `op: 'port'` and one warning names the class.
