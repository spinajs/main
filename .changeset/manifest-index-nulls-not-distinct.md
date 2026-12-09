---
'@spinajs/manifest': minor
'@spinajs/compiler': patch
'@spinajs/orm-postgres': patch
'@spinajs/orm-pglite': patch
'@spinajs/orm': minor
---

`ModelIndex` gains an optional `nullsNotDistinct`, `@Index(columns, { unique: true, nullsNotDistinct: true })` states it, the compiler records it in the manifest, and on a dialect whose new `SqlDialectProfile.nullsNotDistinct` says so (postgres, PGlite) the manifest model source names such indexes in `IColumnDescriptor.NullsNotDistinct`. The option needs `unique: true`. With `db.Models.Source = 'manifest'`, a model upsert with `NULL` in a member of a PostgreSQL 15+ `UNIQUE NULLS NOT DISTINCT` index now targets that index and updates the row it conflicts with, as the PostgreSQL `tableInfo()` source already did; before, it targeted the key and failed with 23505. `migrate-diff` does not emit `NULLS NOT DISTINCT` yet.
