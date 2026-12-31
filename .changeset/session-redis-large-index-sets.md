---
"@spinajs/session-provider-redis": patch
---

`RedisSessionStore` ends the sessions of a tenant with a very large index set. The set keeps an id for every session that expired without a logout, and after about 120,000 of them `deleteByTenant` failed with a `RangeError`, so deleting the tenant stopped and its live sessions stayed signed in. `deleteBySubject`, `deleteByExternalKey` and `listBySubject` had the same limit.
