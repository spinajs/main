---
'@spinajs/orm': patch
---

A `@Primary() @Uuid()` key is left to the database under both column sources: with `db.Models.Source: 'manifest'` the constructor no longer fills it with a client UUID. An application-generated key is `@Primary({ generated: 'uuid' })`; use it on MySQL and on SQL Server `binary(16)` keys, where such a model has no key after insert.
