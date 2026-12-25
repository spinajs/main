---
"@spinajs/orm-sqlite": patch
---

`schema().cloneTable()` on SQLite throws `MethodNotImplemented('orm-driver-sqlite has no table clone')` instead of a `TypeError` from resolving an unregistered compiler. SQLite has no `CREATE TABLE ... LIKE`, and a `CREATE TABLE ... AS SELECT` copy would lose keys, constraints and defaults, so both shallow and deep clones are refused.
