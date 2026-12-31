---
"@spinajs/orm": major
"@spinajs/orm-cli": patch
---

On postgres, mysql and mssql a migration run takes only the session lock of the database (`pg_try_advisory_lock`, `GET_LOCK`, `sp_getapplock`). It no longer writes or reads the row in the lock table. A crashed run frees the lock at once; the next run no longer watches its row for 10 s. SQLite, PGlite and `Migration.Lock.Mode: 'table'` keep the row, because they have no other lock.

The row also kept some runs apart that a session lock does not:

- When the connection that holds the lock breaks during a long migration, a second run starts that same migration again from the top while the first is still in it. The first run stops before its next migration. `migrate-status` says "interrupted" while the first run still works; its text now says so.
- A process of version 3.0.28 or earlier, which knows only the row, and a process of this version no longer keep each other out. Version 3.0.29 and later takes the same session lock.
- A run with `Lock.Mode: 'table'` and one with `'auto'` on the same database no longer keep each other out.
- PgBouncer in transaction mode and mysql multi-primary clusters under `'auto'`: nothing keeps two runs apart any more.
- Two processes that write the schema of one database differently (`Schema` unset, `'public'`) take two different locks.

`SessionMigrationLock.acquireRow()` and `tableLock()` are removed.

Migration: when the old version is 3.0.28 or earlier, stop its migrations before the first `migrate-up` of this one. Use the same `Lock.Mode` and `Schema` in every process that migrates a database. Set `Migration.Lock.Mode: 'table'` behind PgBouncer in transaction mode and on a mysql multi-primary cluster. Write long migrations so that they can run twice.
