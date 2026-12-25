---
"@spinajs/orm": major
---

The option `locked` of `MigrationRunner.up()` / `down()` and of `IMigrationRunOptions` is removed: a call inside `withRunLock()` reuses the locks held there. A custom `OrmMigrationService` that reads `options.locked` must read `options.lock`, or it waits for a lock the runner already holds until `Lock.Timeout`. `OrmMigrator.migrate({ connection, placement })` now holds the lock of the placement until its `data()` seeds are done; it locked the base connection, so two runs could seed one placement at the same time. `withRunLock()` takes the placement as fourth argument.
