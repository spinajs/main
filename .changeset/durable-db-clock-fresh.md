---
"@spinajs/durable": minor
"@spinajs/queue": patch
"@spinajs/workflow": patch
---

`DbClock` has a new method `fresh(onRefreshError)`: database time for code without a loop that calls `sync()`. It waits for the first read only and reads again in the background once the last read is a minute old.

`WorkflowService` uses it. A process that starts, signals, cancels or retries workflows without running `WorkflowWorker` now follows the database clock for as long as it lives; until now it read the clock once. A failed later read is logged as a warning on `WORKFLOW`. The outbox writer uses it too and works as before, except that it skips its own read when something else in the process read the clock within the last minute.

Nothing to do.
