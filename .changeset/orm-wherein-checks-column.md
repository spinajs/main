---
'@spinajs/orm': patch
---

`whereIn()` / `whereNotIn()` with a list of values check the column as `where()` does once the ORM has read the model's table: a column the model does not have throws `InvalidArgument` (`column X not exists in model Y`) instead of failing at the database. A model whose table was not read and the junction table of a many-to-many populate are not checked.
