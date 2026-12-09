---
'@spinajs/orm': patch
---

With `db.Models.Source = 'manifest'`, a model's column descriptors now carry its unique constraints, as the PostgreSQL `tableInfo()` source already did: each column of a unique `@Index` or a `@Column({ unique: true })` is flagged `Unique` and names its constraints in `UniqueConstraints`, under the name migrate-diff gives them. An upsert on a table with a composite `@Index(['TenantId', 'Code'], { unique: true })` therefore targets that constraint under the manifest source too, instead of the key, where an existing row failed it with 23505; `getOrNew()` looks the row up by both columns.
