---
'@spinajs/orm': patch
---

`whereIn()` / `whereNotIn()` with a list of values check the column as `where()` does once the ORM has read the model's table: a column the model does not have throws `InvalidArgument` (`column X not exists in model Y`) instead of failing at the database. Calls that worked before and now throw, as `where()` already did for them: a column in another case than the model's on a case-insensitive database, a joined table's column named without qualification, and with the manifest as the column source a column the manifest does not list. A model whose table was not read and the junction table of a many-to-many populate are not checked.
