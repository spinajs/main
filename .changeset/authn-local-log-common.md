---
"@spinajs/authn-local": patch
---

`@spinajs/authn-local` depends on `@spinajs/log-common` instead of `@spinajs/log`, and no longer on `@spinajs/orm`, which it does not import. An application that imports one of the two lists it in its own `package.json`.
