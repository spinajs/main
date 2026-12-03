---
"@spinajs/authz-orm": patch
---

An upsert that soft-deletes, restores, archives or unarchives an existing `@AccessResource` row (an `InsertOrUpdate` or `onDuplicate().update()` whose update list names its `@SoftDelete` or `@Archived` column, or an `orReplace()` insert) publishes one authz change (`scope:<type>:<id>`) after its commit, as an update of the column does. Before, it published nothing, so a cached allow on the hidden row (and a cached deny on the restored one) lasted until `authz.cache.ttlSeconds`. A row the upsert inserts publishes nothing, as a plain insert. When the write capture cannot read the upsert's rows, every primary key it names is published. Cost: such an upsert of a resource type that names no `@Parent` and that no `@Parent` names is now captured, so the capture reads the rows its conflict values reach before and after it, and `db.WriteCapture.MaxRows` applies to it.
