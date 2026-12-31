---
"@spinajs/configuration-db-source": minor
---

`DbConfigWatcher` has a public `start(poll, intervalMs)`, `untilDisposed()` and `Disposed` next to `dispose()`. A subclass registered with `.as(DbConfigWatcher)` can override `start()` to decide when the poll of the watched options runs. The watch itself behaves as before.

A subclass that already has a member of one of these names, or of the private names `disposals`, `stopTimer` and `polling`, has to rename it.
