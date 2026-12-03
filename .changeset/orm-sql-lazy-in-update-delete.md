---
"@spinajs/orm-sql": patch
---

A `Lazy` condition in an update or a delete, at the top or inside a where group, compiles into the statement's where clause instead of throwing `TypeError: Cannot read properties of undefined (reading 'Container')`.
