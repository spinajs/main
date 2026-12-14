---
"@spinajs/authn-keys": minor
---

A key revocation made inside an application transaction is published on the credential change bus, and evicted from this process's key cache again, after the commit. Before, it was published before the commit, so a lookup in between could cache the key as still valid until `authn.keys.cache.ttlSeconds`, and a revocation that rolled back was published anyway. `KeyStore` gains `afterCommit(cb)` (runs `cb` at once; `OrmKeyStore` waits for the commit); a `KeyStore` of your own inherits it unchanged (a class that `implements KeyStore` instead of extending it adds `afterCommit(cb) { return Promise.resolve(cb()).then(() => undefined); }`). If the publish fails after the commit (logged), or the process stops between the commit and the publish, other processes accept the key until their cache entry expires, at most `authn.keys.cache.ttlSeconds`; the revocation itself stays committed.
