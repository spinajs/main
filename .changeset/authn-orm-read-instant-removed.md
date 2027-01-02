---
"@spinajs/authn-orm": major
"@spinajs/authn-webauthn": patch
---

`readInstant` is removed from `@spinajs/authn-orm`: the datetime columns of the models are `DateTime` values already. Use `instantFromDb` of `@spinajs/orm` for a value that raw SQL returned.
