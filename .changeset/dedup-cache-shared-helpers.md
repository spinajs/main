---
"@spinajs/cache": patch
"@spinajs/cache-http": patch
"@spinajs/cache-orm": patch
---

Uses the shared `parseDuration`, `isPlainObject` and `compareStrings` of `@spinajs/util` instead of local copies; no behaviour change.
