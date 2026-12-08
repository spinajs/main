# @spinajs/tenancy-orm

Tenant isolation in the SpinaJS ORM. A model declared with `@Tenant()` is confined to the current tenant of
`@spinajs/tenancy`: selects, updates and deletes built from the model get the tenant predicate, inserts get the tenant
column, a statement with no tenant scope throws, and a shape the middleware cannot filter is refused. Import
`@spinajs/tenancy-orm` in the app entry before the boot, so the Orm sees its query middleware.

Not covered yet: raw joins (SQL text); the static `Model.populate(relation, owner)`; raw SQL, and
`driver.execute(builder)` / `executeStream(builder)`, which skip the statement rule (their joins are confined, except
a right join written from a many-to-many junction model that is a tenant model); schema builders, a view over a tenant
table or a table clone with data included.

On PostgreSQL and PGlite, `@Tenant({ rls: true })` and the migration `spinajs tenant:rls` writes put row level security
on the table, which covers raw SQL too.

`DbTenantRegistry` keeps tenants in the `tenants` table on the connection alias `tenancy` (`db.Aliases.tenancy`,
`default` unless the app maps it elsewhere); `TenantStateService` moves a tenant between its states.

See `docs/tenancy-orm/README.md`.
