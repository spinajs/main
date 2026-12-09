---
"@spinajs/orm": patch
---

`getOrCreate(pk, data)` looks up only by the `Unique` columns that `data` carries, and never by a primary key column through `data`: the key is matched through `pk`. On PostgreSQL, where the table info reports the primary key as `Unique`, `getOrCreate(null, data)` without the generated key in `data` no longer throws `InvalidArgument: value cannot be undefined`.
