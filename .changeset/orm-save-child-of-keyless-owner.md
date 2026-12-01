---
"@spinajs/orm": major
---

`save()` of a child whose foreign key comes from an owner without its key throws `OrmException` (`<insert | update> of relation <name> of <Owner> needs the owner's key value (<column>)`) before the statement. That covers a has-many member of an owner whose key is `null` and a belongs-to pointing at such an owner. It used to insert the child with a `NULL` foreign key, or update a kept child to it, and resolve. Deferred self-references, a belongs-to that is unset, and a child detached on purpose are unchanged. `0` and `''` are keys.

Major: a call that resolved now throws (#1359, #1395, #1434, #1464, #1473).
