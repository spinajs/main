---
"@spinajs/orm": patch
---

Instance `destroy()` deletes a row keyed `0` or `''`. It took those keys for missing and resolved `undefined` without deleting anything; only a key column that is `null` or `undefined` now skips the delete.
