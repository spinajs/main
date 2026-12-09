---
'@spinajs/manifest': minor
'@spinajs/orm': minor
'@spinajs/orm-sql': patch
'@spinajs/orm-postgres': patch
'@spinajs/orm-pglite': patch
---

`migrate-diff` creates an `@Index` flagged `nullsNotDistinct` as `UNIQUE ... NULLS NOT DISTINCT` on a dialect whose profile declares the new `SqlDialectProfile.uniqueNullsNotDistinct` (postgres and PGlite). It reports `MIG008` (error) on any other dialect, or when the dialect is unknown. A live index on the same columns whose NULL handling differs is replaced: it is dropped and then created, as one DESTRUCTIVE change. Two models that declare the same index with different NULL handling raise `MIG001`. The schema builder gains `driver.index().nullsNotDistinct()`. The shared `SqlIndexQueryCompiler` refuses it with `NotSupported`, and the postgres `tableIndexes()` now reports `nullsNotDistinct`.
