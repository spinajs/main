---
"@spinajs/orm": patch
---

The model methods that come in pairs (`find`/`findOrFail`, `get`/`getOrFail`, `first`/`last`, `newest`/`oldest`) share their query. Setting `PrimaryKeyValue` no longer puts the key as an extra property on a `@BelongsTo` relation object, where nothing read it.
