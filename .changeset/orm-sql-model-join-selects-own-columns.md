---
"@spinajs/orm-sql": major
---

A select with a model, a join and no column list compiles `SELECT <alias>.*` instead of `SELECT *`. The joined table's columns overwrote the model's own in the row (the last `Id` won), so a model loaded by `Model.query()` with a join carried the joined table's key, and a later `update()`, `save()` or `destroy()` of it wrote to another row. `asRaw()` of such a query now returns the model table's columns only; select the joined columns to read them. A query without a model still selects `*`.
