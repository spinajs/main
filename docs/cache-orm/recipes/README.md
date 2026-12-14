# cache-orm recipes

Task-sized guides to `@spinajs/cache-orm`: caching ORM lookups and lists, keeping them correct after writes, invalidating after writes the ORM cannot see, and caching statements whose reads it cannot describe.

| Recipe | Use it when |
| --- | --- |
| [Cache model lookups and lists](01-cache-lookups-and-lists.md) | Rows and lists are read far more often than written and you want no hand-written keys or invalidation |
| [Keep cached lists correct after writes](02-keep-cached-lists-correct-after-writes.md) | A write to one customer's rows must not empty the cache of every other customer |
| [Invalidate the cache after raw SQL or an outside write](03-invalidate-after-raw-sql.md) | Triggers, cascades, raw SQL or another application change rows behind the ORM |
| [Cache a query with a raw condition or a sub-select](04-cache-a-query-with-raw-sql-or-a-sub-select.md) | `.cache()` threw `CacheOpaqueStatement`, or you want to see the tags and key of a select |

For caching values that are not query results, see the [cache recipes](../../cache/recipes/README.md); for models and queries, the [orm recipes](../../orm/recipes/README.md).
