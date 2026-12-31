---
"@spinajs/cache-orm": patch
---

The cache's write observer drops two checks that could never apply. The ORM hands no observer a write whose builder was pointed at another table, and the invalidation middleware always sees a write before the observer does. Nothing changes for an application.
