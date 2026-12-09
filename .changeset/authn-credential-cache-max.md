---
"@spinajs/authn-token": patch
"@spinajs/authn-keys": patch
---

`authn.token.cache.ttlSeconds` and `authn.keys.cache.ttlSeconds` above 300 are used as 300, with one warning: they bound how long a process that missed a revocation keeps accepting the credential. Behaviour change for 3.x applications that set a larger value: more cache misses, no refusal.
