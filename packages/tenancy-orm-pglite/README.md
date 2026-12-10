# `@spinajs/tenancy-orm-pglite`

The PGlite side of schema mode of `@spinajs/tenancy-orm`, for tests and local development.

- `import '@spinajs/tenancy-orm-pglite'` once, before the Orm resolves. It registers `PgliteTenantPlacement` as a `TenantPlacementDriver` and brings `@spinajs/tenancy-orm-postgres`.
- The base connection must name `Options.Shared`: every tenant connection is a view of that one PGlite instance. A connection with an instance of its own throws `NotSupported` (`TEN006`).
- Everything else is the PostgreSQL driver's: the search path `<tenant schema>, <schemas of the base connection>`. Whether the tenant's schema and its tables exist, the PGlite ORM driver of the base connection answers.
- Docs: `docs/tenancy-orm/05-schema-mode.md`.
