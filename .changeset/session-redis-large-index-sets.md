---
"@spinajs/session-provider-redis": patch
---

`deleteBySubject`, `deleteByExternalKey`, `deleteByTenant` and `listBySubject` of `RedisSessionStore` no longer fail with a `RangeError` on a very large index set. Before, the sessions of such a set stayed live.
