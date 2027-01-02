---
"@spinajs/orm": minor
"@spinajs/authz-orm": minor
---

`ModelBase` has a typed field `_alsoOutput`: the names of a row's own properties that are no column and that `dehydrate()`, `dehydrateWithRelations()` and `toJSON()` add to their result, unless `omit` names them.

`.withAccess()` of `@spinajs/authz-orm` uses it for the access map (`$access`) and no longer puts its own `dehydrate()` and `dehydrateWithRelations()` on every row. **Breaking** for code written against an earlier build of `@spinajs/authz-orm` 4: a model that overrides `dehydrate()` without calling `super.dehydrate()`, or a registered dehydrator that does not extend `StandardModelDehydrator`, has to write the access map itself. The names in `omit` now leave the map out.
