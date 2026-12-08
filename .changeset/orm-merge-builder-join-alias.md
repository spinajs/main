---
"@spinajs/orm": patch
---

`mergeBuilder()` of a builder that carries a join and has no alias makes that builder's joins and conditions the receiving query's own, so the join's `ON` names the table the query selects from, also after a later `setAlias()`. It named a default alias of the merged builder that the `FROM` never declared, and the statement failed at the server.
