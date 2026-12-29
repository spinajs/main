---
"@spinajs/email": major
"@spinajs/teams": patch
---

`redactText()` of `@spinajs/email` is removed. `redactError()` of `@spinajs/util` follows the same rule: each secret, raw and URI-encoded, the longest first. Migration: replace `redactText(err.message, secrets)` with `errorMessage(redactError(err, secrets))`, where `errorMessage` comes from `@spinajs/exceptions`.
