---
"@spinajs/orm": patch
---

The schema builders (`createTable()`, `dropView()`, `createPolicy()` and the others) share one base class that names their query method, so a query middleware registered for `SCHEMA` reaches each of them. Nothing changes for an application.
