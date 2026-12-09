# orm-sqlite recipes

Tasks specific to the SQLite driver: a database file, in-memory test databases, and parallel reads in WAL mode. For models, relations, transactions and migrations in general, see the [`@spinajs/orm` docs](../../orm/README.md).

| Recipe | Use it when |
| --- | --- |
| [Set up a SQLite database file](01-set-up-a-database-file.md) | You start an app or tool that keeps its data in one local file |
| [Test against an in-memory database](02-test-with-an-in-memory-database.md) | Each test needs a fresh, migrated database without a server |
| [Serve reads in parallel from a WAL database file](03-serve-reads-in-parallel.md) | Many requests read while one writer commits, or you stream large results |
