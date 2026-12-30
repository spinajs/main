---
"@spinajs/cache-orm": patch
---

The cache's write observer no longer checks whether a builder was pointed at another table: the ORM hands no observer such a write. Nothing changes for an application.
