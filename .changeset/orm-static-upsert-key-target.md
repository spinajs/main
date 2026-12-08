---
"@spinajs/orm": patch
---

A static `Model.insert(row, InsertBehaviour.InsertOrUpdate)` on a model without a unique column conflicts on its primary key. It named no conflict target, so the builder took the unique columns alone, and on SQLite a table keyed only by its rowid key threw `no unique or primary key columns defined`. A model with a unique column keeps conflicting on its unique columns.
