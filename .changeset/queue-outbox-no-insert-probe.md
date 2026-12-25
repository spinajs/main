---
"@spinajs/queue": patch
---

The outbox no longer compiles a test insert on every outbox connection at boot. Every ORM driver of the framework supports `orIgnore()`, so the check could not fail; `assertInsertOrIgnore()` and `insertOrIgnoreProbe()` are gone. A connection in `queue.outbox.connections` that does not exist still fails the boot.
