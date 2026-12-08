---
"@spinajs/orm": patch
---

A static `Model.insert(row, InsertBehaviour.InsertOrUpdate)` names a conflict target: the one unique column other than the key that the row carries, also when the row carries its key, else the primary key. It named none, so the builder took every column the driver flags `Unique`:

- On SQLite a table keyed only by its rowid key, or by a composite key, has none, and the upsert threw `no unique or primary key columns defined`. It now conflicts on the key.
- On MSSQL, which flags only UNIQUE constraints, a model without one threw the same. It now merges on its key.
- PostgreSQL, and SQLite with any other single-column key, flag the key too. A model with a key and a unique column then got `ON CONFLICT ("Id", "Code")`, which matches no constraint (42P10 on PostgreSQL). It now conflicts on the unique column.

A row that carries several unique columns keeps the untargeted form.
