---
"@spinajs/orm": patch
---

An instance `update()`, `save()`, `insertOrUpdate()` or `archive()` on SQLite writes a changed column set to `undefined` as NULL, as MySQL, PostgreSQL and MSSQL do; it used to leave the column out and the model dirty. Inserts still leave an `undefined` column out, and a relation-managed foreign key set to `undefined` while its relation holds no target is still not written. See the upgrade guide.
