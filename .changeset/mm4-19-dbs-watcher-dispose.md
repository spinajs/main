---
"@spinajs/configuration-db-source": minor
---

From the 3.x merge-up (#959). Breaking: a `bootstrap()` that finds the `Orm` already resolved now checks the table, writes the exposed options and starts the watch at once; `DbConfigWatcher` runs the poll, and disposing the container stops it before the Orm closes.

An application that resolved the `Orm` before its bootstrappers ran got neither the rows nor the watch before; now its watched rows are applied to the live configuration. `await DI.resolve(DbConfigWatcher).dispose()` stops the watch by hand, and a poll in flight applies nothing once it is disposed. A sweep that runs again replaces the timer instead of adding a second one.
