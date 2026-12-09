---
"@spinajs/authz-rebac": minor
---

`TupleStore.read(object, relation, { limit })` and `reverse(subject, relation, objectType, { limit })` return at most `limit` tuples or objects (`0` returns none), so a tool that shows tuples to a person reads only what it shows. `DbTupleStore` puts the limit into its query and `MemoryTupleStore` stops early; both refuse a `limit` that is not a whole number of 0 or more with `AuthzConfigError`. The engine's checks pass no limit; a custom store that ignores the option stays correct.
