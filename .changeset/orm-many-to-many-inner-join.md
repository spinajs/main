---
"@spinajs/orm": major
---

Breaking: the `joinMode` option of `@HasManyToMany` and `IRelationDescriptor.JoinMode` are removed. An eager many-to-many `populate()` now always joins the target table with an inner join, so a link whose target row no longer exists gives no member, as `relation.populate()` of a loaded model already did. Until now such a link gave a member with only `null` columns.

Before, `sync()`, `update()` and `save()` threw when the list held such a member. Now they run, and **`sync()` deletes the links of targets the list does not hold**: targets that no longer exist, that are soft-deleted, or that an `onJoin` condition refuses. `save()` and `update()` keep these links.

What to do: look for `sync()` on a many-to-many list that was loaded with `populate()`. Where a link to a hidden target must stay, call `update()` of the list or `save()` of the owner instead; to unlink one member, call `remove(member)` and then `save()`. Delete `joinMode` from your relation options. `'RightJoin'` gave the same members as the inner join; `'LeftJoin'` was the default. Code that filters out members without a key can drop that filter. An owner without members still gets an empty list. A query middleware that adds a condition in `onJoin` for such a target now drops the members the condition refuses, and it sees `join.method` as `JoinMethod.INNER`.
