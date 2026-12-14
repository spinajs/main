# orm-pglite recipes

Task-first guides to in-process PostgreSQL through PGlite: a local database without a server, test databases per test, and snapshots of a migrated database. Models, relations, transactions and migrations work as on every driver; see the [orm recipes](../../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Develop on PostgreSQL without a server](01-develop-without-a-postgres-server.md) | You want PostgreSQL on a developer machine with no Docker or installed server, and a server in production |
| [Test against PostgreSQL without a server](02-test-without-a-postgres-server.md) | ORM tests should run real PostgreSQL SQL in the test process, each test in an empty schema |
| [Start each test from a migrated snapshot](03-start-tests-from-a-snapshot.md) | Seeds are slow, or every test must start from the same seeded data |
