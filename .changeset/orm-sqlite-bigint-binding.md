---
"@spinajs/orm-sqlite": patch
---

A `bigint` in a statement without a model, or in raw SQL, is written and compared by its value. It was bound as `NULL` without an error.
