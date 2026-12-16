---
"@spinajs/authz-rebac": minor
---

The ReBAC term of a row level security policy (`rebac.rls`) is now built with the ORM query builder through `RebacRlsTerm.applyRls(args, where, row)` and compiled by the connection's driver, so its tuple sub-queries are the same builder calls the `.accessible()` term uses. `RebacRlsTerm.renderSql` is gone. The sub-queries of a policy now use the aliases `authz_rt<n>` and `authz_rp<n>`, so a policy on a table named like an alias still reads its columns from the row.
