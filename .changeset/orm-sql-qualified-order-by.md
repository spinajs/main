---
"@spinajs/orm-sql": patch
---

A model query with a join qualifies a sort by its own column with its table, so `Order.query().select('Name').leftJoin('Customer').orderBy('Id')` no longer fails with an ambiguous column when both tables have `Id`. A select alias and the names of a raw select stay as written.
