---
"@spinajs/orm": patch
---

`save()` on SQLite writes a changed junction-row column set to `undefined` as NULL, as it now writes a model's own column (and as MySQL, PostgreSQL and MSSQL do); it used to leave the column out and send no statement. See the upgrade guide.
