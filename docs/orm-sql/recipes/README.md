# orm-sql recipes

Task-sized walkthroughs of the shared SQL layer under the dialect drivers: seeing the SQL a builder compiles to, changing how one clause compiles on one connection, and adding SQL the builder does not have. Models, relations, transactions, paging and migrations are in the [orm recipes](../../orm/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Check the SQL a query compiles to](01-check-the-sql-a-query-compiles-to.md) | You want a unit test that pins a query's SQL without a database, or to see what a running app sends |
| [Refuse a DELETE without WHERE](02-refuse-a-delete-without-where.md) | A forgotten condition must not empty a table, or you want to swap one compiler on one connection |
| [Add a WHERE condition the builder does not have](03-add-a-where-condition-the-builder-does-not-have.md) | A condition needs SQL the builder methods cannot write safely, rendered per dialect |
