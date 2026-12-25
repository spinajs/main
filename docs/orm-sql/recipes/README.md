# orm-sql recipes

Task-sized walkthroughs of the shared SQL layer under the dialect drivers: seeing the SQL a builder compiles to and adding SQL the builder does not have. To change how one clause compiles on one connection, see [Extending an existing dialect](../08-extending-an-existing-dialect.md). Models, relations, transactions, paging and migrations are in the [orm recipes](../../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Check the SQL a query compiles to](01-check-the-sql-a-query-compiles-to.md) | You want a unit test that pins a query's SQL without a database, or to see what a running app sends |
| [Add a WHERE condition the builder does not have](02-add-a-where-condition-the-builder-does-not-have.md) | A condition needs SQL the builder methods cannot write safely, rendered per dialect |
