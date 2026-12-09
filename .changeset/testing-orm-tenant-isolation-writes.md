---
"@spinajs/testing-orm": minor
---

`tenantIsolation()` runs writes too: `update`, `update-or`, `delete`, `insert`, `insert-foreign-tenant`, `upsert`, `model-less-update` and `model-less-delete`, and fails when one changes, deletes or adds a row of the other tenant. An update writes a value taken from the table that no targeted row of the other tenant holds, so no generator per column type is needed; a column of a unique index is never written, and an insert skips a table that has one. An insert copies only a row whose foreign keys, its own and those a has-many names on it, stay in the tenant. A constraint error counts as refused but not as run. `refused` lists every distinct error of a kind, not only the first. `ISOLATION_READ_KINDS` and `ISOLATION_WRITE_KINDS` list the kinds, and two models of one table are refused.
