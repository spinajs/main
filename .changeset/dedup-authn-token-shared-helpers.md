---
"@spinajs/authn-token": patch
---

Uses the shared `sha256` helper of `@spinajs/util` and `errorCode` of `@spinajs/exceptions` instead of local copies; stored token hashes are unchanged.
