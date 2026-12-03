---
"@spinajs/orm": major
---

`@Recursive()` on a belongs-to relation is refused with `NotSupported` when populated: a recursive populate walks descendants, so it failed with a `TypeError` for any owner with a parent and returned nothing for a root.

Major, because a call that resolved now throws: the populate on root owners resolved, with no parent loaded.
