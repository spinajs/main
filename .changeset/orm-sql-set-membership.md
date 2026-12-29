---
"@spinajs/orm-sql": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-mssql": patch
"@spinajs/orm-sqlite": patch
---

A `whereInSet()` test of your own for a connection is one method now: extend `SqlInSetStatement` and override `membership(column, value)`. The SQL of the shipped drivers does not change.
