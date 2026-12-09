---
"@spinajs/orm": patch
---

Under `db.Models.Source: 'manifest'` the boot warns (`Column drift`, kind `key`) about a `@Primary() @Uuid()` key whose table column has neither a default nor auto-increment: the ORM leaves that key to the database, so an insert without it would fail.
