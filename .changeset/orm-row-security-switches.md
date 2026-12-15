---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": minor
---

`schema().rowSecurity(table)` switches row level security of a table on and off in one statement: `enable()`, `disable()`, `force()` and `noForce()` write `ALTER TABLE ... ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY` and the like, always in the same order. `whenNoPolicyLeft()` switches it off only while no policy is left on the table, in one `DO` block that reads the policy catalog, so the policies another feature keeps there stay enforced. PostgreSQL and PGlite only; every other driver throws `NotSupported`.
