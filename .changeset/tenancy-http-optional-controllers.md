---
"@spinajs/tenancy": minor
"@spinajs/tenancy-http": minor
---

`tenancy.http.optionalControllers` (class names, default `[]`) names the controllers whose undeclared routes need no tenant. With `TenantMiddleware` on every route, the sign-in routes of packages that do not know tenancy, such as `AuthnLoginController` of `@spinajs/authn-http` and `OidcController` of `@spinajs/authn-oidc`, answered 404 `tenant.unavailable` to a request that names no tenant. On a listed controller such a request now runs with no tenant scope; a request that names a tenant is admitted or refused as before. `@TenantRoute()` on a route or class stays decisive. Without the key nothing changes. `TenantMiddleware` gains the protected `admitNamed(ctx)`, which `admit(ctx)` calls.
