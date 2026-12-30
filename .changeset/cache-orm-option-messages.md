---
"@spinajs/cache-orm": patch
---

The errors for a wrong `tags` or `cache` option of `.cache()` show the value they got, as those of `@Cacheable()` do.

`CachedModelInvalidator` finds the connection of a model as `modelDriver()` of `@spinajs/orm` does: it throws `OrmConnectionMissing` when the Orm has no such connection and `OrmNotResolved` before the Orm created any.
