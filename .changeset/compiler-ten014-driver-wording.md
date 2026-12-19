---
"@spinajs/compiler": patch
---

`spinajs doctor`'s TEN014 message uses the wording of the `tenant:rls` refusal: "<table> is on connection <name>, whose driver has no row level security; set rls: false on its model". The rule still judges by the connection's dialect (PostgreSQL and PGlite), which is what the manifest records.
