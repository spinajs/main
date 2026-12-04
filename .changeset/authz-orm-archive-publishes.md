---
"@spinajs/authz-orm": patch
---

An archive or an unarchive of an `@AccessResource` row (`archive()`, or a write of its `@Archived` column) publishes one authz change (`scope:<type>:<id>`) after its commit, like a soft delete. Before, nothing was published, so a cached allow on an archived row (and a cached deny on an unarchived one) lasted until `authz.cache.ttlSeconds`. A row counts as hidden while either its `@SoftDelete` or its `@Archived` column is set, so archiving a soft-deleted row publishes nothing. Cost: every write of the `@Archived` column of a resource model is now captured, so the write capture reads the rows it reaches before and after it; a change is published only when a row's visibility changed. With `db.WriteCapture.MaxRows` set, such a write that reaches more rows is now refused with `WriteCaptureLimitExceeded`.
