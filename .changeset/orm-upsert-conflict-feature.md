---
"@spinajs/orm": minor
"@spinajs/orm-sqlite": patch
"@spinajs/orm-postgres": patch
"@spinajs/orm-mysql": patch
---

A driver declares which unique keys can turn its upsert into an update with `ISupportedFeature.upsertConflict`: `'target'` (PostgreSQL, PGlite, SQLite) or `'anyUnique'` (MySQL). The write capture reads it instead of comparing grammar names. A custom driver that extends none of these and leaves it unset gets the check of every unique key, so some of its upserts are reported with `unknownKeys: true`; declare the member to avoid that.
