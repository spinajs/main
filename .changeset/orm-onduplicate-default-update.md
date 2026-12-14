---
"@spinajs/orm": patch
---

`onDuplicate()` without `update()` compiles as `update([])`: a conflicting row is kept as it is. The update list had no initial value, so the orm-sql, postgres and mssql compilers threw `TypeError: Cannot read properties of undefined (reading 'length')`.
