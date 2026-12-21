---
"@spinajs/cache": patch
---

Uses the shared `parseDuration`, `isPlainObject` and `compareStrings` from `@spinajs/util` instead of local copies; `parseDuration` is still exported from the package. No behaviour change.
