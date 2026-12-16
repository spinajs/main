---
"@spinajs/tenancy-http": minor
---

New subpath `@spinajs/tenancy-http/admin`: the `TenantsAdmin` routes under `/tenants` (create, list, suspend, resume, migrate, export, delete, domains, settings, members), guarded by `@Access`. `GET /tenants/:tenant` returns `settings` only to a caller holding `tenant:settings.manage` at the tenant or `tenant:read` at the global scope. A refused member change answers 403, 404 or 409 by its authz admin code; deleting or resuming a tenant that is not suspended answers 409 (`TenantStateConflict`). The package configuration declares the permissions `tenant:read`, `tenant:create`, `tenant:suspend`, `tenant:resume`, `tenant:migrate`, `tenant:export` and `tenant:delete`; `@spinajs/authz`, `@spinajs/authz-http` and `@spinajs/tenancy-orm` are optional peers.
