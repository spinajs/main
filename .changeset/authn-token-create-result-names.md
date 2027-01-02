---
"@spinajs/authn": major
"@spinajs/authn-token": major
"@spinajs/authn-testing": major
"@spinajs/authn-http": patch
---

`TokenService.create` names its result as `rotate` and `update` do: `{ ok: true, plaintext, token }` instead of `record`, and `{ ok: false, reason }` instead of `code`. Read `result.token.id` and `result.reason`. The output that the hooks of `authn.token.create` see has `token` too.

A service of your own that extends `TokenService` answers the new names. The HTTP answers of the token routes stay as they are.
