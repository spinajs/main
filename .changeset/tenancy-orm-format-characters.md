---
"@spinajs/tenancy-orm": patch
---

A table name or a tenant column name spelled with a format character (a soft hyphen, a zero-width space), which SQL Server's Windows collations ignore, is now refused like the other spellings a database may take for a tenant table or the tenant column (`InvalidOperation`), instead of running unconfined.
