---
"@spinajs/authn": minor
"@spinajs/authn-http": patch
"@spinajs/authn-keys": patch
"@spinajs/authn-token": patch
---

`@spinajs/authn/schemas` exports the limits that the token and the key service check: `TOKEN_NAME_MAX`, `TOKEN_SCOPE_ENTRIES_MAX`, `TOKEN_GRACE_SECONDS_MAX` and `KEY_NAME_MAX`. `@spinajs/authn-token`, `@spinajs/authn-keys` and the routes of `@spinajs/authn-http` use them instead of a number of their own.
