---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": minor
---

`schema().createPolicy(name, table, cb)` and `schema().dropPolicy(name, table)` build `CREATE POLICY` and `DROP POLICY` statements. The policy builder is a where-builder: its conditions are the `USING` clause, with their values written as literals because PostgreSQL stores the policy as text, and it takes `for(command)`, `to(...roles)` and `withCheck(boolean)`. Conditions that compile to nothing are refused rather than written as a policy without `USING`. Only PostgreSQL and PGlite compile them; every other driver throws `NotSupported`.
