---
"@spinajs/orm-sql": major
---

A recursive query (`withRecursive()`, or a `@Recursive()` populate's callback) with a join or a belongs-to populate now fails before it is sent, with a `NotSupported` naming the cause: the join reached only the recursive member, so tree rows were duplicated or dropped silently.

Major, because calls that resolved now reject: `leftJoin` / `innerJoin` on a recursive query and joins in a recursive populate's callback resolved with wrong rows, and `leftJoin('Owner')` resolved with right rows by accident.
