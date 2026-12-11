---
"@spinajs/cache-orm": minor
---

`CacheInvalidationMiddleware`: every ORM write to the table of a `@Cacheable` model bumps the tags of the rows it changed (from the write hints of instance writes and the unit of work, a `WHERE` on the primary key, an insert's values and key), or the whole table when the rows are not known, after its transaction commits; a rollback or a savepoint rollback publishes nothing. `TransactionalTagBus` is the seam for a bus that carries the bumps inside the transaction.
