---
"@spinajs/tenancy-http": minor
---

New subpath `@spinajs/tenancy-http/admin`: the `TenantsAdmin` routes under `/tenants` (create, list, suspend, resume, migrate, export, delete, domains, settings, members), guarded by `@Access`. The package configuration declares the permissions `tenant:read`, `tenant:create`, `tenant:suspend`, `tenant:resume`, `tenant:migrate`, `tenant:export` and `tenant:delete`; `@spinajs/authz`, `@spinajs/authz-http` and `@spinajs/tenancy-orm` are optional peers.
