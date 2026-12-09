---
"@spinajs/orm": patch
---

A statement that a savepoint's own async path issues while that savepoint is being released or rolled back (work its callback started and did not await) now waits on the enclosing level and runs after the savepoint ended. Before, it ran beside `RELEASE` / `ROLLBACK TO`, and a nested `transaction()` made there could open its savepoint beside the next sibling's.
