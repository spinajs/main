---
"@spinajs/authz-orm": patch
---

`.within()` and the plan terms that read `authz_resource_ancestor` through `PlanRow.from()` read the table `AncestorRecord` writes when the query runs on another connection of the same server (`SharedServer`): the sub-query is qualified with the authz connection's database. Before, it read `authz_resource_ancestor` in the query connection's own database, a table the ancestor writes never touch.
