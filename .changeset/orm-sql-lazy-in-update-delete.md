---
"@spinajs/orm-sql": patch
---

A `Lazy` condition in an update or a delete, at the top or inside a where group, compiles into the statement's where clause in its own brackets instead of throwing `TypeError: Cannot read properties of undefined (reading 'Container')`. A `Lazy` of an update or a delete whose callback adds no condition, or adds an aggregate column condition, throws `InvalidArgument`.
