# `@spinajs/tenancy-cache`

Puts the tenant of the current `@spinajs/tenancy` scope into every key of `@spinajs/cache`.

- `import '@spinajs/tenancy-cache'` once; nothing else to register.
- Inside `runInTenant('acme', ...)` every key carries `tenant:acme`: two tenants never read each other's entry.
- Inside `runAcrossTenants(...)` nothing is cached: every read computes, nothing is stored.
- Without a tenant scope every caller shares one keyspace, which no tenant scope reads.
- A tenant change (`tenantChanged(id)`, called by `@spinajs/tenancy-orm` after every change) is published on the cache's tag bus as `tenancy:registry:<id>`: every process sharing the bus forgets the tenant in its registry cache.
- Documentation: `docs/tenancy-cache/README.md`.
