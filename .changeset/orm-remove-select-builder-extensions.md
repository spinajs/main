---
"@spinajs/orm": patch
---

The empty interface `ISelectBuilderExtensions` is removed: no builder type extended it, so a declaration merged into it had no effect. Declare methods of a query extension on `ISelectQueryBuilder`.
