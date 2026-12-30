---
'@spinajs/orm': patch
---

`selectCount()` ignores the order and the paging of the query, so a paged query answers with the total of all pages. With `skip()` it answered `0`, and with an order PostgreSQL refused the statement. Code that cleared the order or the offset before the count can drop that.

On a query with `groupBy()` it still answers with the count of one group, and the order no longer chooses which: `groupBy().order().selectCount()` can return the count of another group than before. Use `count()` there, which keeps the order, with `takeFirst()`. `distinct()` does not change the number: duplicates are counted, as before.
