---
"@spinajs/authn-token": minor
---

`DbTokenService` takes the tenant of a token from the registered `TenantContext` of `@spinajs/principal` and no longer reads the `Tenant` key of the request store itself. Nothing changes with `@spinajs/tenancy`, which registers it. Code that wrote that key by hand registers a `TenantContext` of its own.
