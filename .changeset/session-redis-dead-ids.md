---
"@spinajs/session-provider-redis": patch
---

`RedisSessionStore` removes the ids of expired sessions from its index sets. Before, the sets of a user, a tenant or an external key kept one id for every session that ended by expiry, until a listing or a revocation read them, so Redis memory grew with every login. `save` now checks 10 random ids of each set it writes to and removes those whose session is gone. Sets that are already large shrink with every login; there is nothing to migrate. Each `save` sends one `SRANDMEMBER` per set, all together, and at most one `MGET` more, so it takes up to two round trips more. A Redis user with an ACL needs `SRANDMEMBER`.
