---
"@spinajs/authz-ir": patch
---

Uses `isPlainObject` and `defineOwn` from `@spinajs/util` and the native `Object.hasOwn` instead of local copies; no behaviour change.
