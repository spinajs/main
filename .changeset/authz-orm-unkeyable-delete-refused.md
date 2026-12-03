---
"@spinajs/authz-orm": major
---

A delete of an `@AccessResource` model that reaches a row whose primary key the write capture cannot read as text (a `REAL` such as `1.5`, a date, bytes, an integer above the safe range read as a rounded number), and an `orReplace()` insert that deletes such a row through a unique column, throw `AuthzConfigError` and roll back, for every principal. Before, the row was deleted and its grants stayed, so a row created later with the same id held them. A soft delete or archive that reaches such a row now publishes `*` instead of nothing for it. Give the rows of an access resource string or integer keys.
