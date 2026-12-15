---
"@spinajs/authz-orm": minor
---

Row level security policies written by `spinajs authz:rls` are now built with the ORM query builder and compiled by the connection's driver. Plan term compilers add their policy condition through the new `PlanTermCompiler.applyRls(args, where, row)`, with `RlsRow` reading the session's subject keys and principals; `renderSql` still works and is deprecated. `RlsGenerateInput.driver` is required, `rlsRow(driver, table)` is new, and `authz:rls` fails and writes no file when an `rls` model is on a connection without row level security (anything but PostgreSQL and PGlite). Always-true and always-false policies now read `USING (1 = 1)` and `USING (1 = 0)` instead of `TRUE` and `FALSE`.
