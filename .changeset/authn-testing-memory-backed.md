---
"@spinajs/authn-testing": major
---

The option `memoryBacked` of `MemorySessionIssuer` is removed. It imitated the boot check of `MemorySessionStore`; a test of that check runs it over `MemorySessionStore` of `@spinajs/authn-session`.
