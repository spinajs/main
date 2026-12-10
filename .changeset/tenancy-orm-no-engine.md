---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm` no longer carries PostgreSQL code of its own for schema mode: it asks the ORM driver of the connection for what only the database knows, so `@spinajs/orm-postgres`, or `@spinajs/orm-pglite` with `Options.Shared`, is all schema mode needs. A connection whose driver cannot answer throws `NotSupported` (TEN006) at the first lookup inside a tenant. Row mode and row level security are unchanged.
