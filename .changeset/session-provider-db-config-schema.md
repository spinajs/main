---
"@spinajs/session-provider-db": patch
---

`authn.session.db` has a schema: `cleanupInterval` (1 to 2147483647 ms, default 600000) and `cleanupBatch` (at least 1, default 500) are validated and defaulted at boot instead of coerced in code.
