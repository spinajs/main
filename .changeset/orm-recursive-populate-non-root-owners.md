---
"@spinajs/orm": patch
---

A `@Recursive()` has-many populate gives each owner its own subtree, whether or not the owner has a parent. It threw a `TypeError` for any owner with a parent, including `query().populate('Children')` over a whole table.

Patch, because only calls that threw now resolve; the trees of root owners are unchanged.
