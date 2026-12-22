---
"@spinajs/cache-http": patch
---

Uses the shared `sha256` and `isNonEmptyString` from `@spinajs/util` instead of local copies, and keeps one definition of the per-principal reply check and the client-gone guard of a route; cache keys are unchanged.
