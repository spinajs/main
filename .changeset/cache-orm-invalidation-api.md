---
"@spinajs/cache-orm": minor
---

`invalidateModel(Model)` and `invalidateRow(Model, key, partitions?)` invalidate what a write the ORM cannot see (raw SQL, another application) changed; inside a transaction they apply after its commit.
