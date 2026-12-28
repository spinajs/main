---
"@spinajs/orm-sql": patch
---

`alterTable()` renames the table after its column changes: a rename next to an added, changed or renamed column failed, because the column statement still names the old table.
