---
"@spinajs/authn-token": patch
---

`JwtBearerStrategy` reads the type of a client assertion from `authn.keys.assertion.typ`, as `@spinajs/authn-keys` and `@spinajs/authn-http` do, in place of a copy of its default. An application that keeps the default sees no change.
