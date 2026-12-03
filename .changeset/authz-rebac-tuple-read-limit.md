---
"@spinajs/authz-rebac": minor
---

`TupleStore.read(object, relation, { limit })` and `reverse(subject, relation, objectType, { limit })` return at most `limit` tuples or objects (`0` returns none), so a tool that shows tuples to a person reads only what it shows. `DbTupleStore` puts the limit into its query and `MemoryTupleStore` stops early. The engine's checks pass no limit; a custom store that ignores the option stays correct.
