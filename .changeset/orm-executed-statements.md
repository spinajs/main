---
"@spinajs/orm": patch
"@spinajs/orm-sql": patch
---

The statements a driver ran for a query, which the slow-query capture reads, stand on the query object as `builder.Executed`. The functions `recordStatement()`, `executedStatements()` and `adoptStatements()` are gone; only a driver that implements `execute()` itself called them.
