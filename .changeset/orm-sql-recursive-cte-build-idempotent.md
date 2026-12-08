---
"@spinajs/orm-sql": patch
---

A recursive query compiled twice (`toDB()` then `await`, or a `clone()` of a compiled query) failed with 'multiple references to recursive table'; compiling no longer changes the query.
