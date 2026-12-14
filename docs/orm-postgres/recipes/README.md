# orm-postgres recipes

Task-first guides to what is specific to the PostgreSQL driver: connection setup and schemas, `RETURNING` and `ON CONFLICT`, and transactions that recover from failed statements and serialization failures. Models, relations, streams and migrations work as on every driver; see the [`@spinajs/orm` recipes](../../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to PostgreSQL](01-connect-to-postgresql.md) | You set up or tune a PostgreSQL connection: schema, pool, TLS, timeouts |
| [Read inserted rows back and upsert with ON CONFLICT](02-returning-and-on-conflict-upserts.md) | You need generated keys or server defaults, or create-or-update by a unique column |
| [Recover from a failed statement and retry a transaction](03-recover-and-retry-transactions.md) | A step inside a transaction may fail, or `SERIALIZABLE` transactions fail with `40001` |
