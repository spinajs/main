---
"@spinajs/orm": patch
---

`InsertQueryBuilder.onDuplicate()` without columns, on a model-bound builder, falls back to the model's primary key when no column is flagged `Unique`. SQLite never flags an `INTEGER PRIMARY KEY` (the rowid alias) or a composite key, and MSSQL flags only UNIQUE constraints, so such an upsert threw `no unique ... columns defined in table <t>`; it now conflicts on (MSSQL: merges on) the key. A model with a unique column keeps that column as the target.
