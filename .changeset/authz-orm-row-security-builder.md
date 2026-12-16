---
"@spinajs/authz-orm": minor
---

`authz:rls` switches row level security with the ORM builder (`schema().rowSecurity(table)`) instead of writing the SQL itself. The generated up migration enables and forces row level security in one statement, and the down switches both off in one statement inside its conditional `DO` block, which keeps them on while another policy is left on the table. `pgIdent` and `pgLiteral` are no longer exported.
