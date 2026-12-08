---
"@spinajs/orm": patch
---

The relation loads of rows read with `onPrimary()` or a row lock are never offered to a registered `QueryResultCache`, also when nothing links them to that select by owner: the select a `@Query` or `@Virtual` relation's callback builds, and the populate selects of a clone made after its original ran. The connection the rows came from now also carries whether they were read committed, and every select on that connection while their relations load skips the cache.
