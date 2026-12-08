---
"@spinajs/orm": minor
"@spinajs/orm-sql": patch
"@spinajs/orm-postgres": minor
"@spinajs/orm-pglite": minor
---

`Options.Schema` of a PostgreSQL or PGlite connection may be an ordered list of schemas, set as the session's `search_path`; with a list, table lookups follow the path, a joined table is not qualified, a client whose `SET search_path` fails is ended, and PGlite creates no schema. `@spinajs/orm-postgres` exports `searchPathOf`, `hasSearchPathList`, `searchPathSql` and `IPostgresDriverOptions`; `SqlJoinStatement.tableQualifier` gets the executing connection as a second argument. A migration marked `@Migration(connection, { PerPlacement: true })` is skipped on its connection and applied by a run that names a placement connection (`MigrationRunner.up(name, { connection, placement })`, also `down`, `status` and `pending`). With one schema name and no marked migration nothing changes.
