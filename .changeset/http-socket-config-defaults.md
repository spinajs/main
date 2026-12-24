---
"@spinajs/http-socket": patch
---

`http.shutdownTimeout`, `idempotency.lease`, `authn.token.headerName` and `system.manifest` are read without defaults in code: they come from the configuration schemas of `@spinajs/http`, `@spinajs/idempotency`, `@spinajs/authn` and `@spinajs/configuration`, which this package loads.
