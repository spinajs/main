# orm-mssql recipes

Tasks specific to the Microsoft SQL Server driver: connection setup, generated keys and `MERGE` upserts without `RETURNING`, and migrations in T-SQL. Models, relations, transactions and migrations in general work as on every driver; see the [`@spinajs/orm` recipes](../../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to SQL Server](01-connect-to-sql-server.md) | You set up or tune a SQL Server connection: TLS, pool, timeouts, schema, named instance |
| [Get generated keys and upsert with MERGE](02-generated-keys-and-merge-upserts.md) | You need the key of an inserted row, insert a batch, or create-or-update by a unique column |
| [Write migrations for SQL Server](03-write-migrations-for-sql-server.md) | You create or change tables on SQL Server and need valid T-SQL types, Unicode text and atomic migrations |
