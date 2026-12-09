# `@spinajs/tenancy-orm-postgres`

The PostgreSQL side of schema mode of `@spinajs/tenancy-orm`.

- `import '@spinajs/tenancy-orm-postgres'` once, before the Orm resolves. It registers `PostgresTenantPlacement` as a `TenantPlacementDriver`; nothing else to configure.
- A tenant connection gets the search path `<tenant schema>, <schemas of the base connection>`. The shared schemas are the base connection's `Options.Schema`, or `public`.
- Before a tenant connection opens, the tenant's schema is looked up in `pg_namespace` and its tables in `pg_class`, on the base connection.
- Docs: `docs/tenancy-orm/05-schema-mode.md`.
