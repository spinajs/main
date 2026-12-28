---
"@spinajs/orm": patch
---

`MigrationRunner` no longer leaves an `AsyncLocalStorage` enabled for each instance that ran a migration. On Node 22 every enabled storage slows each promise of the process, so an application that migrates tenant schemas at run time got slower with every tenant. A second runner used inside `withRunLock()` of the first now reuses the lock it holds.
