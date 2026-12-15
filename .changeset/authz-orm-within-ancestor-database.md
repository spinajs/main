---
"@spinajs/authz-orm": patch
"@spinajs/orm": minor
---

`.within()` and every plan term that reads an authz table through `PlanRow.from()` (`authz_resource_ancestor`, the RBAC `authz_assignment`) read the tables of the authz connection when the query runs on another connection of the same server: the sub-query is qualified with the authz connection's database. Before, it read the tables of the query connection's own database, which the authz stores never write.

`OrmDriver.sharesServerWith(other)` is new: whether two drivers are one connection or two connections of one server (same `SharedServer`, same `Driver`). `UnitOfWork.sharesTransaction` uses it.
