---
"@spinajs/orm": patch
---

`InsertQueryBuilder.onDuplicate()` without columns falls back to the model's primary key when no column is unique. On SQLite an `INTEGER PRIMARY KEY` (the rowid alias) is never reported unique, so `Model.insert(data, InsertBehaviour.InsertOrUpdate)` of a model keyed by one threw `no unique or primary key columns defined in table <t>`. On MSSQL, which does not report a key unique either, the key becomes the `MERGE` match columns of such a model. A model with a unique column keeps that column as the conflict target.
