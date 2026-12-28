---
"@spinajs/authz-cache": patch
"@spinajs/authn-cache": patch
---

`dispose()` of `TagBusChangeBus` and `TagBusCredentialChangeBus` no longer waits for a cache that never answers.
