---
"@spinajs/orm": patch
---

Keyset paging, `firstOrThrow()` and the write capture use the shared helpers of the package instead of copies. Nothing changes for an application.
