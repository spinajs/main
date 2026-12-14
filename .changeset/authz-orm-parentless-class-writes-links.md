---
"@spinajs/authz-orm": patch
---

An insert or a parent-column update through a class of a resource type without `@Parent` now keeps the ancestor links of the row when another class of that type on the same table declares the parents. Before, such a write left the row without links (or with its old parent) until `authz:ancestors-rebuild` ran, so grants on its ancestors did not reach it.
