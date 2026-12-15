---
"@spinajs/tenancy-orm": minor
---

Schema mode asks the ORM driver of the connection for the schemas it reads (`OrmDriver.schemas()`) and for the options of a tenant connection (`OrmDriver.optionsForSchemas()`). A PostgreSQL connection, or a PGlite one with `Options.Shared`, serves schema mode with its driver package alone. A driver that cannot answer is refused with one message, at the first lookup inside a tenant and at the read of the schema-mode columns: `NotSupported` "tenancy-orm: connection <name>, which uses <driver>, cannot serve schema isolation: <the driver's message> (TEN006)".
