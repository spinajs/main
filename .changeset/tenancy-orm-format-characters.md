---
"@spinajs/tenancy-orm": patch
---

A table name or a tenant column name spelled with a character a collation may ignore (a soft hyphen, a zero-width space, a control character, a Hangul filler), or with a compatibility letter that has no lower case (`ℐ`), is now refused like the other spellings a database may take for a tenant table or the tenant column (`InvalidOperation`), instead of running unconfined.
