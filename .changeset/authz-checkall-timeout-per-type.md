---
'@spinajs/authz': patch
---

`checkAll()` reads the ancestors of a type at most until one read of that type outlasts `authz.engine.modelTimeoutMs`: the later entries of the type whose ancestors the request has not read are denied with `model_error` without a read. A batch of N refs on a hung adapter took N × `modelTimeoutMs` (about 200 s for 100 entries at the 2000 ms default); it now takes one timeout. Entries of other types and type-level entries are still checked. An entry of a hung type that came after the timeout was checked and could be allowed before; it is denied now.
