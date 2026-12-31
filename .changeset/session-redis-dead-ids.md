---
"@spinajs/session-provider-redis": patch
---

`RedisSessionStore` removes the ids of expired sessions from its index sets. Before, the sets of a user, an impersonator or a tenant kept one id for every session that ended by expiry, until a listing or a revocation read them, so Redis memory grew with every login. `save` now checks 10 random ids of each set it writes to and removes those whose session is gone. Sets that are already large shrink with every login; there is nothing to migrate. The set of an external key gets no later login, so its last ids stay until a back-channel logout reads it. Each `save` sends one `SRANDMEMBER` per set, all together, and at most one `MGET` more, so it takes up to two round trips more. A Redis user with an ACL needs `SRANDMEMBER`.
