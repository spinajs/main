---
"@spinajs/authz-orm": major
---

An `orReplace()` insert of an `@AccessResource` model whose rows the write capture cannot read (a table with a unique index over several columns or with an expression part, a value without key text, keys the connection did not report) throws `AuthzConfigError` and rolls back, for every principal. Before, it deleted the conflicting row without forgetting its scopes, so a row created later with the same id held the old row's grants. Update the row in place (`onDuplicate(...).update(...)`), give the replace a key the capture can read, or delete and insert.
