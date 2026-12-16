---
"@spinajs/tenancy-http": patch
---

`@AllTenants(reason)` routes refuse a session or API token bound to one tenant with `TenantRefused` (404, or 403 with `tenancy.http.unknownTenant: 403`), so a credential made for one tenant never runs in the cross-tenant scope. A credential bound to all tenants (`'*'`) or to none still passes, and the route's policy decides.
