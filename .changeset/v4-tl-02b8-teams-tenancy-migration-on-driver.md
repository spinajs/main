---
"@spinajs/tenancy-orm": patch
---

The teams tenancy migration drops the unique `teams.slug` with `alterTable('teams', (t) => t.dropUnique(['slug']))` inside `schemaChangeTransaction()` instead of a statement per SQL dialect and a hand rebuild of `teams` on SQLite. On SQLite it now keeps the columns, indexes and triggers an app added to `teams`, and refuses only when a view or another table's trigger names `teams`, naming them. On every engine it fails, changing nothing, when `teams` has no unique key over `slug`.
