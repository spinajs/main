---
"@spinajs/orm": patch
---

No behaviour change. The static `insert()` of a model is split in two (the insert-or-ignore, insert-or-update and insert-or-replace choice for a single row moved to a helper of its own) so the package passes the lint complexity rule again.
