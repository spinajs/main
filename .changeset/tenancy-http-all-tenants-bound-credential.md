---
"@spinajs/tenancy-http": patch
---

`@AllTenants(reason)` routes refuse a session or API token bound to one tenant with `TenantRefused` (404, or 403 with `tenancy.http.unknownTenant: 403`), so a credential made for one tenant never runs in the cross-tenant scope. A credential bound to all tenants (`'*'`) or to none still passes, and the route's policy decides. The binding is checked on both principals of the request, authz's (`Principal`) and the credential's (`AuthnPrincipal`), on these routes and on routes that require a tenant, so a share-link or service principal in front of a bound credential no longer hides its binding.
