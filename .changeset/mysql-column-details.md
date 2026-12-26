---
"@spinajs/orm": patch
"@spinajs/orm-mysql": patch
---

`schema().tableInfo()` on MySQL reports the length of a `varchar(n)` or `char(n)` column, the column comment and `unsigned`; before it gave `-1`, an empty text and `false`. The JSON schema of a model now has `maxLength` and `description`, so a request body with a text longer than its column is refused by the validation instead of the database, and `spinajs migrate-diff` compares the lengths.
