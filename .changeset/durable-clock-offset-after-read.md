---
"@spinajs/durable": patch
---

`DbClock.sync()` takes the local time after the database has answered. A wait for a connection no longer counts as a difference between the clocks, so `now()` does not run ahead of the database after a slow read. Nothing to do.
