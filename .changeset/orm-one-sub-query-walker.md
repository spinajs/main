---
"@spinajs/orm": patch
---

The hooks that run for the sub-queries of a query find them with one shared walk instead of two copies. Nothing changes for an application.
