# @spinajs/testing-orm

Databases and data for ORM tests.

- [Test databases](./01-test-databases.md): `createTestDatabase()`, a fresh PostgreSQL schema per test on one
  in-process PGlite, or a copy of a migrated template.
- [Model factories](./02-factories.md): `defineFactory()`, `factory()`.
- [Tenant isolation](./03-tenant-isolation.md): `tenantIsolation()` from `@spinajs/testing-orm/tenancy`, a property
  that fails when a statement run in one tenant reads or changes a row of another.
- [Recipes](./recipes/README.md): task-first guides to test databases and factories.

It builds on `@spinajs/testing` (`createTestApp`) and `@spinajs/orm-pglite`.
