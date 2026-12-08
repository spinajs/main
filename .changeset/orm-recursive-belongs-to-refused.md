---
"@spinajs/orm": major
---

`@Recursive()` on a belongs-to relation is refused with `NotSupported` when populated: a recursive populate walks descendants, so it failed with a `TypeError` for any owner with a parent and returned nothing for a root. A recursive many-to-many, `@Query` or `@Virtual` relation is refused the same way (a `@Query` or `@Virtual` one failed with a plain `Error` before).

Major, because a call that resolved now throws: the populate on root owners resolved, with no parent loaded.
