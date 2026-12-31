---
"@spinajs/teams": major
---

`hashesEqual` is no longer exported: import `timingSafeEqualStr` from `@spinajs/util/crypto`. The package uses the shared `isPlainObject`, `isNonEmptyString`, `randomToken`, `hmacSha256`, `timingSafeEqualStr` of `@spinajs/util` and `errorMessage` of `@spinajs/exceptions` instead of local copies; invitation token generation, hashing and comparison are unchanged. The message of an aggregate error naming a failed undo can differ for a thrown non-Error object.
