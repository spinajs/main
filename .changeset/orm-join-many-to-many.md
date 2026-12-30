---
'@spinajs/orm': minor
'@spinajs/orm-sql': minor
---

A join by the name or the target model of a many-to-many relation (`Order.query().leftJoin('Tags')`) goes through the junction table. It used to compare the key of the owner with the key of the target and returned rows that are not linked. Such a join returns other rows now, one per link: check code that relied on the old ones. If your code worked around this with two explicit joins, they keep working.

A soft-deleted or archived link is not joined, as `populate()` and `whereExist()` hide it.

- A join finds the relation without regard to letter case, as `populate()` does.
- The third argument of a join, the query callback, runs also when the second one is `undefined`. It was ignored without an error.
- `sourceTableAlias` of an explicit join is used in the `ON`. It was ignored.
