---
"@spinajs/audit-orm": major
---

A number outside the safe integer range has no audit subject id: on SQLite and on MySQL with `@spinajs/orm-mysql`'s defaults such a key arrives rounded and named another row. `@AuditReads` records the read of such a row as one event for the statement (`data.keyless: true`) instead of under its neighbour's id, `row.audit()` of such a row throws `AuditConfigError`, and `Model.audit().of()` given such a number rejects with it (pass the key as a string or a bigint). Keys within the safe range, bigints and strings are unchanged.
