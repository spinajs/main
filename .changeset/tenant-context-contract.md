---
"@spinajs/principal": minor
"@spinajs/tenancy": minor
"@spinajs/authn-session": minor
"@spinajs/authn": patch
---

`TenantContext` of `@spinajs/principal` tells a package which tenant the running code is in, without a dependency on `@spinajs/tenancy`: `current()` answers the tenant id, `'*'` across all tenants, or `undefined`. `@spinajs/tenancy` registers the answer. `DefaultSessionIssuer` binds sessions with it and no longer reads the `Tenant` key of the request store itself; code that wrote that key by hand without `@spinajs/tenancy` registers a `TenantContext` of its own.

`DefaultSessionIssuer.revokeTenant()` refuses `'*'` and an empty value; any other text ends the sessions bound to it, which are none when it is no tenant id.
