---
"@spinajs/email-verification": patch
---

Two `emailVerification.lists.sources` or `emailVerification.http.providers` entries with one name now fail the boot in the schema (`InvalidConfiguration`) instead of throwing when the sync or the HTTP verifier runs; `emailVerification.redis.keyPrefix` defaults to `ev:` in the schema, and the package config file lists the schema defaults.
