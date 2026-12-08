---
"@spinajs/authz-orm": patch
---

A derived parent (the tenant column `@spinajs/tenancy-orm/authz` adds to every class of a tenant model) no longer stands for declared ones. A class with only derived parents, on a table where another class of its type declares `@Parent`, takes that class's parents, declared and derived, with its own derived ones beside them: in its writes, in the column changelog and the `requireHistory` guard, and in `authz:ancestors-rebuild` and the parent reads, whichever class registered first. Before, a parentless view class on a tenant table wrote and rebuilt only the tenant link, so a parent-column update through it kept the row under its old parent and was not logged for decision replay. `ParentEntry` gains `derived?: true`.
