---
"@spinajs/configuration-db-source": patch
---

From the 3.x merge-up (#923). Options are swept after migrate-up creates the table.

The bootstrapper checks the `configuration` table again on `orm.migrated`, so after `migrateTestDatabase()` or an app's own start-up migration the exposed options are written without another boot. `whenSwept()` settles once the sweep a signal started has written its rows or failed. A `migrate-up` in another process still needs a restart of the running app.
