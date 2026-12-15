---
"@spinajs/authz-orm": patch
---

A move of a resource (an update of a `@Parent` column) takes the new parents from the write capture's locking read instead of reading them again before its lock waits. On MySQL that plain read opened the REPEATABLE READ snapshot too early: a move under a parent another transaction was still inserting found no such parent after the wait, and the moved row and every row below it lost their links above it.
