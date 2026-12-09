---
"@spinajs/orm": patch
---

`dehydrateWithRelations()` no longer overflows the call stack on a deep relation tree (a parent chain of about 1,500 levels threw `RangeError`). `StandardModelWithRelationsDehydrator` walks the populated relations with an explicit stack and gives the same object as before. A nested model whose class overrides `dehydrateWithRelations()` (as `UserBase` does to filter its metadata), or whose container resolves another dehydrator, is still dehydrated through its own method, and a registered subclass that overrides `dehydrate()` is still called for every nested model. With the standard dehydrator, a relation cycle (a populated back-reference) throws `OrmException` naming the relation instead of `RangeError`; under a subclass that overrides `dehydrate()` it still ends in `RangeError`. New protected member: `dehydrateNode()`.
