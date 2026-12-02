---
"@spinajs/orm-sql": patch
---

A MySQL upsert of a model with a single `AUTO_INCREMENT` key reports the key of the row it hit. MySQL reports the conflicting row's key only when `ON DUPLICATE KEY UPDATE` changes a value, so a model instance without its key whose upsert changed nothing stayed keyless, and its later `update()` sent `WHERE Id IS NULL` and changed nothing. The clause now starts with `` `Id` = LAST_INSERT_ID(`Id`) ``, which changes no row and makes the statement report the key. An upsert without a model, or of a model with another key, compiles as before. The affected-row count is unchanged (1 for an unchanged row under `FOUND_ROWS`, 2 for a changed one).

Patch: a model instance that stayed keyless now gets its key; nothing that worked behaves differently.
