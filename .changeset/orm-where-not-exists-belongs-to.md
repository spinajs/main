---
"@spinajs/orm": major
---

`whereNotExists()` on a belongs-to relation returns the rows without a parent: without a callback it compiles `<fk> IS NULL` (it compiled `<fk> IS NOT NULL`, the same as `whereExist()`), with a callback it no longer drops rows whose foreign key is NULL. Queries using it return other rows. `ExistsRelationHandler.apply()` takes an optional `negated` argument.
