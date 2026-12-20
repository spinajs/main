---
"@spinajs/privacy": patch
---

Retention matches a reference into a column other than the primary key against the value the deleted row holds when its transaction reads the row again, also for the nullify on another connection, not against the value read when the run was planned. A referenced value changed during the run no longer leaves a reference to the deleted row behind.
