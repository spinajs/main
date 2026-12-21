---
"@spinajs/idempotency": patch
---

Uses `sha256` of `@spinajs/util` and `isCrash` of `@spinajs/exceptions` instead of local copies; keys and fingerprints are unchanged, and `isCrash` is still exported.
