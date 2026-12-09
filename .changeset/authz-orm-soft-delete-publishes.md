---
"@spinajs/authz-orm": patch
---

A soft delete or a restore of an `@AccessResource` row (`destroy()` of a `@SoftDelete` model, or an update of its `@SoftDelete` column) publishes one authz change (`scope:<type>:<id>`) after its commit, on the bus of the domain `authz.orm.domain` names. Before, nothing was published, so a cached allow on a soft-deleted row (and a cached deny on a restored one) lasted until `authz.cache.ttlSeconds`. Cost: every write of the `@SoftDelete` column of a resource model is now captured, so the write capture reads the rows it reaches before and after it, also for `archive()`, which writes the whole row; a change is published only when a row's visibility changed. With `db.WriteCapture.MaxRows` set, such a write that reaches more rows is now refused with `WriteCaptureLimitExceeded`.
