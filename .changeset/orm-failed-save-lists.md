---
"@spinajs/orm": patch
---

A failed `save()` also puts back the members of each to-many list. Rows that a model hook added to a list stayed in it after the rollback; on SQLite, which gives their keys out again, a repeated `save()` could move rows of another owner to this one.
