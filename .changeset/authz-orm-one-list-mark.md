---
"@spinajs/authz-orm": patch
---

`.accessible()`, `.unscoped()`, `.within()`, `.withAccess()` and `.withFields()` store what they declare through one function, and `restrict()` reads the conditions of a query through the public `Statements`. Nothing changes for an application.
