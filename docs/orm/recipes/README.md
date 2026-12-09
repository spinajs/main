# orm recipes

Task-sized walkthroughs of `@spinajs/orm`: models, relations, saving graphs, transactions, concurrency, large results, reusable queries and migrations.

| Recipe | Use it when |
| --- | --- |
| [Map a table to a model and query it](01-model-a-table-and-query-it.md) | You start working with a table: declare the model, boot the ORM, read and write rows |
| [Load an order with its customer and lines](02-load-related-records.md) | A response needs rows of several related tables, or you filter by related rows |
| [Save an order and its lines in one call](03-save-a-model-graph.md) | You edit a parent and its children together and want one atomic write of only what changed |
| [Run several writes in one transaction](04-run-writes-in-a-transaction.md) | Statements must succeed or fail together, and side effects must wait for the commit |
| [Reject a stale edit with optimistic locking](05-reject-a-stale-edit.md) | Two users or jobs can change the same row and a lost update is a bug |
| [Page and stream large result sets](06-page-and-stream-large-results.md) | An API lists rows page by page, or a job reads a whole table |
| [Reuse query conditions with scopes and extensions](07-reuse-query-conditions.md) | The same conditions are copied across services and should have one name |
| [Change the schema with a migration](08-change-the-schema-with-a-migration.md) | You create or change tables, seed reference data, or need a migrated test database |
