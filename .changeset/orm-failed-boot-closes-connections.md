---
"@spinajs/orm": patch
---

A failed `DI.resolve(Orm)` disconnects every connection it had opened, whatever step failed; before, only a failed migration check or `db.StrictTableCheck` did.
