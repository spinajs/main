---
"@spinajs/email": patch
---

Uses the shared `redactError` from `@spinajs/util` instead of a local copy; no behaviour change, `redactError` is still exported from this package.
