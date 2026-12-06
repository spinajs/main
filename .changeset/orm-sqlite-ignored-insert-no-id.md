---
"@spinajs/orm-sqlite": patch
---

An insert that writes no row (an `orIgnore()` insert whose rows all conflict, a `RAISE(IGNORE)` trigger) reports `LastInsertId: 0` with `RowsAffected: 0`, as MySQL and PostgreSQL do. It reported the row id of the connection's previous insert, which could be a row of another table or another tenant.
