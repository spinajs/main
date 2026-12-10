---
"@spinajs/tenancy-orm": minor
---

Schema mode needs the placement driver of the database, from a package of its own: `import '@spinajs/tenancy-orm-postgres'` or `import '@spinajs/tenancy-orm-pglite'` before the Orm resolves. `@spinajs/tenancy-orm` no longer carries a PostgreSQL driver: without an engine package a lookup of a schema-mode connection inside a tenant throws `NotSupported` (TEN006, "no placement driver supports connection ..."). Row mode and row level security are unchanged.
