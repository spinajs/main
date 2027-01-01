---
"@spinajs/tenancy": minor
"@spinajs/tenancy-http": minor
---

`tenancy.http.optionalControllers` (class names, default `[]`) names the sign-in controllers of packages that do not know tenancy, such as `AuthnLoginController` and `AuthnMfaController` of `@spinajs/authn-http`. With `TenantMiddleware` on every route they answered 404 `tenant.unavailable` to a request that names no tenant. On a listed controller such a request now runs with no tenant scope, on the routes that carry no tenancy declaration; a tenant the request names is admitted or refused as before. A session issued without a scope is bound to no tenant. Without the key nothing changes.
