# @spinajs/testing-orm

Databases and data for ORM tests.

- [Test databases](./01-test-databases.md): `createTestDatabase()`, a fresh PostgreSQL schema per test on one
  in-process PGlite, or a copy of a migrated template; `testServerDatabase()`, a database on a PostgreSQL or MySQL
  server.
- [Model factories](./02-factories.md): `defineFactory()`, `factory()`.
- [Tenant isolation](./03-tenant-isolation.md): `tenantIsolation()` from `@spinajs/testing-orm/tenancy`, a property
  that fails when a statement run in one tenant reads or changes a row of another.
- [Cache transparency](./04-cache-transparency.md): `cacheTransparency()` from
  `@spinajs/testing-orm/cache-transparency`, the differential suite of a query cache.
- [Recipes](./recipes/README.md): task-first guides to test databases and factories.

It builds on `@spinajs/testing` (`createTestApp`) and `@spinajs/orm-pglite`.
