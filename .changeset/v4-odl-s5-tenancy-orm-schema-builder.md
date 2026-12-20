---
'@spinajs/tenancy-orm': patch
---

Schema mode and the tenant schema lifecycle ask the connection's schema builder (`schema().schemaExists()`, `tablesIn()`, `schemaComment()`, `createSchema()`, `dropSchema()`, `schemaCommentStatement()`, `schemaNameRefusal()`); refusals and messages are unchanged.
