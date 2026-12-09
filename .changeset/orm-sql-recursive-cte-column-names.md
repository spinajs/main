---
"@spinajs/orm-sql": patch
---

On a recursive query, `selectCondition()` and raw select columns work (they threw a `TypeError`), and a column selected with an alias is returned under its alias (it came back under the column's name).
