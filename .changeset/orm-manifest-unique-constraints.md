---
'@spinajs/orm': patch
---

With `db.Models.Source = 'manifest'`, a model's column descriptors now carry its unique constraints, as the PostgreSQL `tableInfo()` source already did. Every column of a unique `@Index` or a `@Column({ unique: true })` names its constraints in `UniqueConstraints`, each named as migrate-diff names the indexes it creates (the name only groups the columns). An upsert on a table with a composite `@Index(['TenantId', 'Code'], { unique: true })` therefore targets that constraint under the manifest source too, instead of the key, where an existing row failed it with 23505. Only the column of a single-column constraint is flagged `Unique`: a composite's members are not, so the untargeted `onDuplicate()` still matches a constraint on SQLite and MSSQL. `getOrNew()` now also looks a row up by the columns of a composite unique constraint.
