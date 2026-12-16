---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": minor
---

Three new where-conditions on every query builder: `whereColumnIsSessionSetting(column, setting)` compares a column with the text of a session setting (an unset or empty setting matches no row), `whereMemberOfRole(role)` holds when the database user running the statement is a member of a database role, and `wherePolicyExists(table, { permissive, except })` holds when a table has a row level security policy that the filter keeps (wrap it in `whereNot()` for "no such policy"). Postgres and PGlite compile them; other drivers throw `NotSupported`.
