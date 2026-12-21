---
"@spinajs/teams": patch
---

Uses the shared `isPlainObject`, `isNonEmptyString`, `randomToken`, `hmacSha256`, `timingSafeEqualStr` of `@spinajs/util` and `errorMessage` of `@spinajs/exceptions` instead of local copies; invitation token generation, hashing and comparison are unchanged (fixed-vector test added). The message of an aggregate error naming a failed undo can differ for a thrown non-Error object.
