---
"@spinajs/authn-keys": patch
---

`DefaultKeyRegistry.register` returns the record it stored and no longer reads it back through the key cache. A key registered in your own transaction is unknown to `byId` as soon as that transaction rolls back; before, the process that registered it kept it for `authn.keys.cache.ttlSeconds`.
