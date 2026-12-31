---
"@spinajs/authz": patch
---

Uses the shared helpers of `@spinajs/util` (`isObjectLike`, `isStrictPlainObject`, `defineOwn`, `parseCidr`, ...) instead of local copies; no behaviour change. Messages built from a non-Error value in scope attribute schema errors now show it through `String()` instead of JSON.
