---
"@spinajs/tenancy": minor
"@spinajs/tenancy-http": minor
---

`tenancy.http.optionalControllers` (class names, default `[]`) names the controllers whose undeclared routes need no tenant. With `TenantMiddleware` on every route, the sign-in routes of packages that do not know tenancy, such as `AuthnLoginController` of `@spinajs/authn-http` and `OidcController` of `@spinajs/authn-oidc`, answered 404 `tenant.unavailable` to a request that names no tenant. On a listed controller such a request now runs with no tenant scope; a tenant named by the host, the route or an authenticated caller is admitted or refused as before, through `admit()`. The `x-tenant` header of an anonymous caller is not trusted and names no tenant: a sign-in that carries only this header now succeeds instead of answering 404, and its session is bound to no tenant, so routes that require a tenant refuse it. `@TenantRoute()` on a route or class stays decisive. A listed name no controller mounted at the start has is logged as a warning when the server starts listening. Without the key nothing changes. New export: `proposeTenant`, the first proposal of a resolver chain before its admission.
