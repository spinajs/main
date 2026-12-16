---
"@spinajs/testing-orm": minor
---

`@spinajs/testing-orm/cache-transparency`: `cacheTransparency()` generates sequences of ORM writes and reads (instance writes, unit-of-work graph saves, bulk updates and deletes, transactions with rollbacks and savepoints) on copies of the unit-of-work fixture models and fails when a read through the query cache answers differently from the same read without it, or when the cache answers a read it must refuse. `@spinajs/cache` is an optional peer dependency of the subpath.
