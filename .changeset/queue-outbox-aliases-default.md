---
"@spinajs/queue": patch
---

The outbox migration source reads `db.Aliases` without its own empty default: the ORM configuration schema declares it.
