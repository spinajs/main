---
"@spinajs/authz-orm": patch
---

An insert or a parent-column update through a class of a resource type without `@Parent` now writes its `column` changelog entry (`<type>:<id>#parent`) when another class of that type on the same table declares the parents. Before, such a write logged nothing, so decision replay read the row's old parent after a move.
