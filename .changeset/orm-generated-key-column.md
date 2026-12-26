---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
"@spinajs/orm-sqlite": patch
"@spinajs/orm-mysql": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mssql": patch
---

`@spinajs/orm` exports `generatedKeyColumn(descriptor)`: the single primary key column that the database numbers itself, or `undefined`. A driver that extends `TableKeyOperations` can call the protected method `uniqueKeysOver(table, columns, partial)` to find the unique keys over exactly these columns. The shipped drivers use both; `dropUnique()` and the reported insert keys stay the same.
