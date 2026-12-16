---
"@spinajs/privacy": patch
---

Retention counts in `deleted`, and tells the `retained` listeners, only the rows its own delete removed. A row another writer deleted after the run read its keys is no longer reported as retained.
