---
"@spinajs/authz-orm": patch
---

With `authz.orm.requireHistory` on, an insert or a parent-column update through a class of a resource type without `@Parent` is now judged by the parents of the class of that type on the same table that declares them. Before, such a write counted as touching no relation column, so it ran even when no history observer recorded the parent column.
