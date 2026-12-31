---
"@spinajs/authn-token": patch
---

The schema now validates and defaults `authn.token.generation` and `authn.token.cache` (`cache.ttlSeconds` above 300 fails boot instead of being capped with a warning), and the code no longer re-checks `authn.token.*` or `authn.jwt.issuers` values the schema already judged; `DEFAULT_TOKEN_CACHE` is removed.
