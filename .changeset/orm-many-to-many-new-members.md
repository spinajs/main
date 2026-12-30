---
'@spinajs/orm': major
---

`sync()` and `update()` of a many-to-many list insert every new member that no row stands for, also one that has its key before the insert (a generated uuid, an `assigned` key). They used to write only its link. A new member whose key names a stored row is still a reference: the row is linked and not changed.

**Breaking:** a new member without a key is written with a plain insert, as `save()` does, no longer with an upsert. If your code adds `new Tag({ Name: 'red' })` to link the tag that already has this unique name, the call now fails with `UniqueViolation`: load the tag and add the loaded model.

**Breaking:** `save()`, `update()` and `sync()` write one link for a member that is in the list twice, with the junction data of its first entry. They used to write one link per entry. If a pair may have several junction rows in your application (a quantity or a note per row), write those rows through the junction model.

A failed `sync()` or `update()` of a many-to-many list puts its members back as they were, as a has-many list does, so the same objects can be written again.
