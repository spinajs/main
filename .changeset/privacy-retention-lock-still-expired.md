---
"@spinajs/privacy": patch
---

Retention locks the rows it reads inside the delete's transaction (`forUpdate()` where the connection supports row locks), so under READ COMMITTED a writer that changes a referenced value or refreshes a row after that read waits for the delete instead of slipping past it.
