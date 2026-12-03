---
"@spinajs/orm": patch
---

`mergeBuilder()` of a builder that carries a join and has no alias gives that builder the alias of the query it is merged into (the query gets its default alias first when it has none). The join's `ON` named a default alias of the merged builder that the `FROM` never declared, so the statement failed at the server ("no such column", "no such table").
