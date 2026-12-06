---
"@spinajs/orm-sql": major
---

A model query whose join selects a column under a name the model has (`select('Id')`, `select('Name')`, an alias that is a model column, or a joined `select('*')` that shares a column name) is refused with `InvalidArgument` when it compiles. The row holds one value per name, so the joined value replaced the model's, its key too, and a later `update()` or `destroy()` of the model wrote another row. The message names the column, the join and the name to use instead (`select('Id', 'ClientId')`).
