---
"@spinajs/orm": patch
---

The static `Model.where()` and `Model.select()` no longer add `*` to the column list. A later `select(column)` narrows the query instead of appending to `*`: `Folder.where('ParentId', 1).select('Id')` compiles to ``SELECT `Id` ...`` (was ``SELECT *,`Id` ...``) and works as a `whereIn()` sub-select. Without a `select()` the query still compiles to `SELECT *`, as `Model.query()` does. Code that read `getColumns()` right after `Model.where()` no longer sees a `*` column. Any `select(column | RawQuery)`, `selectCondition()`, `min()` / `max()` / `sum()` / `avg()` or join callback `select()` after `Model.where()` / `Model.select()` now yields only those columns, and the models lack the rest of the row: to add a column to the full row, call `select('*')` first.
