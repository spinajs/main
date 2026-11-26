---
"@spinajs/authn-token": patch
---

A token revocation made inside an application transaction is published on the credential change bus, and evicted from this process's validation cache again, after the commit. Before, it was published before the commit, so a validation in between could cache the old state until `authn.token.cache.ttlSeconds`, and a revocation that rolled back was published anyway.
