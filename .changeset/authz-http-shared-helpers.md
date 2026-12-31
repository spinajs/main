---
"@spinajs/authz-http": patch
---

Uses the shared `timingSafeEqualDigest`, `getOwnPath` and `isObjectLike` helpers of `@spinajs/util` instead of local copies; `fromBody` now also reads nothing through a path segment named `__proto__`, `constructor` or `prototype`.
