---
"@spinajs/cache-orm": minor
---

`cache.orm.bulkWrites: 'capture'` (default `'table'`): a bulk update or delete of a `@Cacheable` model bumps the row and partition tags of the rows the ORM write capture read, instead of every entry of its table, through the new `CacheWriteObserver`. The capture runs such a statement in a transaction with locking reads and limits it to the rows it read, and the cache bumps every one of them. The write stays whole-table with `db.WriteCapture.MaxRows` set, while `db.WriteCapture.Required` lists any table, on a connection whose dialect has no row locks, for a composite key, for a `partitionBy` column the table lacks, for an update of the key, for a model builder pointed at another table with `in()`, and when the statement's count of affected rows does not fit the rows read. Rows the database changes by itself in the same table (a self-referencing cascade, a trigger) are not bumped with `'capture'`.
