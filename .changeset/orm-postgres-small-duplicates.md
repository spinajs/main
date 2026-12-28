---
"@spinajs/orm-postgres": patch
---

The PostgreSQL driver writes the table-exists query, the lookup of a table schema and the access to the transaction client once each, and no longer reads a catalog column it did not use.
