---
"@spinajs/configuration-db-source": minor
---

From the 3.x merge-up (#959). `DbConfigWatcher` runs the poll; disposing the container stops it before the Orm closes.

`await DI.resolve(DbConfigWatcher).dispose()` stops the watch by hand, and a poll in flight applies nothing once it is disposed. A sweep that runs again replaces the timer instead of adding a second one. A `bootstrap()` that finds the `Orm` already resolved now sweeps the exposed options and starts the watch at once; before, an application that resolved the `Orm` before its bootstrappers ran got neither.
