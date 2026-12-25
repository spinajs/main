---
"@spinajs/orm": major
---

`TableMigrationLock.acquireUnderAdvisory()`, `migrationLockAdvisoryMark()` and `MIGRATION_LOCK_ADVISORY_HEARTBEAT` are removed, with the protected `TableMigrationLock.take()` and the `advisory` parameters of `claim()` and `steal()`. They took the lock-table row beside a session lock, and no driver does that any more. `TableMigrationLock.acquire()` works as before: a row that an earlier version left with `:advisory:` in its `Owner` is stolen once it is older than `Lock.StaleAfter`, as any other row.

Migration: a driver of your own that extends `SessionMigrationLock` needs no change. One that called `acquireUnderAdvisory()` next to its own lock drops the call, or registers `TableMigrationLock` alone.
